import { describe, expect, it } from 'vitest';
import type { AgentInstanceResponse, ProjectResponse } from '@/lib/backend-api';
import {
  distinctAgentNames,
  distinctProjects,
  filterWantsActiveOnly,
  getLastPathPart,
  groupSessions,
  isAgentScratchWorktree,
  machineSectionOrder,
  matchesSessionFilters,
  mergeRenderedOrder,
  moveRenderedKey,
  normalizeWorktreePath,
  projectGroupKey,
  rankMachines,
  rankProjects,
  sessionsByMachine,
  spansMachines,
  splitProjectByMachine,
  splitProjectByWorktree,
  withEmptyProjectGroups,
  worktreeListingTarget,
  worktreeSessionPaths,
  type LiveWorktree,
} from './session-grouping';

const base: AgentInstanceResponse = {
  id: 'x',
  agent_type_id: 't',
  agent_type_name: 'claude',
  name: null,
  status: 'ACTIVE',
  started_at: '2026-01-01T00:00:00.000Z',
  ended_at: null,
  latest_message: null,
  latest_message_at: null,
  project: null,
  pinned_at: null,
};

const make = (over: Partial<AgentInstanceResponse>): AgentInstanceResponse => ({
  ...base,
  ...over,
});

const proj = (over: Partial<ProjectResponse> & { id: string }): ProjectResponse => ({
  name: over.id,
  key: null,
  git_remote_url: null,
  color: null,
  icon: null,
  icon_image_uri: null,
  icon_source: null,
  is_inbox: false,
  is_archived: false,
  archived_at: null,
  directories: [],
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  ...over,
});

const projectMap = (...ps: ProjectResponse[]) =>
  new Map(ps.map((p) => [p.id, p]));

describe('getLastPathPart', () => {
  it('returns the last segment, ignoring trailing slashes', () => {
    expect(getLastPathPart('/Users/dev/projects/vicoa-web/')).toBe('vicoa-web');
    expect(getLastPathPart('/a/b/c')).toBe('c');
    expect(getLastPathPart('solo')).toBe('solo');
  });
});

describe('filterWantsActiveOnly', () => {
  it('is false for terminal / all filters, true otherwise', () => {
    expect(filterWantsActiveOnly('all')).toBe(false);
    expect(filterWantsActiveOnly('done')).toBe(false);
    expect(filterWantsActiveOnly('closed')).toBe(false);
    expect(filterWantsActiveOnly('not_closed')).toBe(true);
    expect(filterWantsActiveOnly('in_progress')).toBe(true);
    expect(filterWantsActiveOnly('in_review')).toBe(true);
  });
});

describe('groupSessions', () => {
  it('sorts newest first and pulls pinned into a leading Pinned group', () => {
    const older = make({ id: 'older', latest_message_at: '2026-01-01T00:00:00.000Z' });
    const newer = make({ id: 'newer', latest_message_at: '2026-06-01T00:00:00.000Z' });
    const pinned = make({ id: 'pinned', latest_message_at: '2020-01-01T00:00:00.000Z', pinned_at: '2026-01-01T00:00:00.000Z' });

    const groups = groupSessions([older, newer, pinned], 'all', 'time');
    expect(groups[0].key).toBe('PINNED');
    expect(groups[0].instances.map((i) => i.id)).toEqual(['pinned']);

    // pinned excluded from the time groups; newer before older within a group
    const allNonPinned = groups.slice(1).flatMap((g) => g.instances.map((i) => i.id));
    expect(allNonPinned).toEqual(['newer', 'older']);
  });

  it('filters by status (in_review only shows AWAITING_INPUT)', () => {
    const active = make({ id: 'a', status: 'ACTIVE' });
    const awaiting = make({ id: 'b', status: 'AWAITING_INPUT' });
    const done = make({ id: 'c', status: 'REVIEWED' });

    const groups = groupSessions([active, awaiting, done], 'in_review', 'time');
    const ids = groups.flatMap((g) => g.instances.map((i) => i.id));
    expect(ids).toEqual(['b']);
  });

  it('groups by project using the last path segment, no-project last', () => {
    const p1 = make({ id: 'p1', project: '/home/me/alpha' });
    const p2 = make({ id: 'p2', project: '/home/me/beta' });
    const none = make({ id: 'none', project: null });

    const groups = groupSessions([p1, p2, none], 'all', 'project');
    expect(groups.map((g) => g.label)).toEqual(['alpha', 'beta', null]);
    expect(groups[2].instances.map((i) => i.id)).toEqual(['none']);
  });

  it('groups by status and only includes the Archived group for all/closed filters', () => {
    const active = make({ id: 'a', status: 'ACTIVE' });
    const closed = make({ id: 'c', status: 'COMPLETED' });

    const all = groupSessions([active, closed], 'all', 'status');
    const archived = all.find((g) => g.key === 'CLOSED');
    expect(archived?.label).toBe('Archived');

    const notClosed = groupSessions([active, closed], 'not_closed', 'status');
    expect(notClosed.map((g) => g.key)).not.toContain('CLOSED');
  });

  it('filters by agent, leaving pinned sessions visible', () => {
    const claude = make({ id: 'claude', agent_type_name: 'Claude Code' });
    const codex = make({ id: 'codex', agent_type_name: 'Codex' });
    const pinnedCodex = make({
      id: 'pinned-codex',
      agent_type_name: 'Codex',
      pinned_at: '2026-01-01T00:00:00.000Z',
    });

    const groups = groupSessions([claude, codex, pinnedCodex], 'all', 'time', 'Claude Code');
    const ids = groups.flatMap((g) => g.instances.map((i) => i.id));
    expect(ids).toEqual(['pinned-codex', 'claude']);

    const all = groupSessions([claude, codex, pinnedCodex], 'all', 'time', 'all');
    expect(all.flatMap((g) => g.instances)).toHaveLength(3);
  });
});

describe('groupSessions project order', () => {
  it('ranks projects by the custom order, unranked alphabetical, no-project last', () => {
    const a = make({ id: 'a', project: '/x/alpha' });
    const b = make({ id: 'b', project: '/x/beta' });
    const c = make({ id: 'c', project: '/x/gamma' });
    const none = make({ id: 'n', project: null });

    const groups = groupSessions([a, b, c, none], 'all', 'project', 'all', ['gamma', 'alpha']);
    expect(groups.map((g) => g.label)).toEqual(['gamma', 'alpha', 'beta', null]);
  });
});

describe('rankProjects', () => {
  const list = ['A', 'B', 'C', 'D'].map((id) => ({ id }));
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

  it('puts the ranked ids first, in rank order, and keeps the rest as they were', () => {
    expect(ids(rankProjects(list, ['C', 'A']))).toEqual(['C', 'A', 'B', 'D']);
  });

  it('ignores ranked ids the list does not have', () => {
    expect(ids(rankProjects(list, ['Z', 'D']))).toEqual(['D', 'A', 'B', 'C']);
  });
});

describe('moveRenderedKey', () => {
  it('puts the dragged key before the hovered one on its upper half, after it on its lower half', () => {
    expect(moveRenderedKey(['A', 'B', 'C'], 'A', 'C', false)).toEqual(['B', 'A', 'C']);
    expect(moveRenderedKey(['A', 'B', 'C'], 'A', 'C', true)).toEqual(['B', 'C', 'A']);
    expect(moveRenderedKey(['A', 'B', 'C'], 'C', 'A', false)).toEqual(['C', 'A', 'B']);
    expect(moveRenderedKey(['A', 'B', 'C'], 'C', 'A', true)).toEqual(['A', 'C', 'B']);
  });

  it('stays put once moved past a taller group the pointer is still over', () => {
    // A dragged down onto B's lower half lands below B. B is taller, so the
    // pointer is now on B's lower half again: that must not swap them back.
    const moved = moveRenderedKey(['A', 'B'], 'A', 'B', true);
    expect(moved).toEqual(['B', 'A']);
    expect(moveRenderedKey(moved!, 'A', 'B', true)).toBeNull();
    // Same going up.
    const up = moveRenderedKey(['B', 'A'], 'A', 'B', false);
    expect(up).toEqual(['A', 'B']);
    expect(moveRenderedKey(up!, 'A', 'B', false)).toBeNull();
  });

  it('is null over the dragged group itself or a key not on screen', () => {
    expect(moveRenderedKey(['A', 'B'], 'A', 'A', true)).toBeNull();
    expect(moveRenderedKey(['A', 'B'], 'A', 'Z', true)).toBeNull();
  });
});

describe('mergeRenderedOrder', () => {
  it('deals the on-screen keys into the slots they held, off-screen keys stay put', () => {
    // X and Y have no session on screen (filtered out); the user drags C to the top.
    expect(mergeRenderedOrder(['A', 'X', 'B', 'Y', 'C'], ['C', 'A', 'B'])).toEqual([
      'C', 'X', 'A', 'Y', 'B',
    ]);
  });

  it('keeps a plain reorder when everything is on screen', () => {
    expect(mergeRenderedOrder(['A', 'B', 'C'], ['B', 'C', 'A'])).toEqual(['B', 'C', 'A']);
  });

  it('appends keys the full order does not know, and still honours their drop slot', () => {
    // N is a basename group (session with no project link): not rankable
    // server-side, but dragging it to the top must still take effect locally.
    expect(mergeRenderedOrder(['A', 'B'], ['N', 'A', 'B'])).toEqual(['N', 'A', 'B']);
    expect(mergeRenderedOrder(['A', 'X', 'B'], ['B', 'N', 'A'])).toEqual(['B', 'X', 'N', 'A']);
  });

  it('is the rendered order when nothing was ranked yet', () => {
    expect(mergeRenderedOrder([], ['B', 'A'])).toEqual(['B', 'A']);
  });

  it('drops nothing when the rendered subset is a strict subset', () => {
    expect(mergeRenderedOrder(['A', 'B', 'C'], ['C', 'B'])).toEqual(['A', 'C', 'B']);
  });
});

describe('groupSessions archived projects', () => {
  it('drops archived projects, keeps no-project sessions and pinned ones', () => {
    const a = make({ id: 'a', project: '/x/alpha', project_id: 'PA' });
    const b = make({ id: 'b', project: '/x/beta', project_id: 'PB' });
    const none = make({ id: 'n', project: null });
    // Pinned sessions bypass filters (explicit "keep visible"), even if archived.
    const pinnedBeta = make({
      id: 'pinned-beta',
      project: '/x/beta',
      project_id: 'PB',
      pinned_at: '2026-01-01T00:00:00.000Z',
    });

    const map = projectMap(proj({ id: 'PA' }), proj({ id: 'PB', is_archived: true }));
    const groups = groupSessions([a, b, none, pinnedBeta], 'all', 'time', 'all', [], map);
    const ids = groups.flatMap((g) => g.instances.map((i) => i.id));
    expect(ids).toEqual(['pinned-beta', 'a', 'n']);
  });

  it('labels a project group with the DB name, not the path basename', () => {
    const a = make({ id: 'a', project: '/home/me/alpha', project_id: 'PA' });
    const map = projectMap(proj({ id: 'PA', name: 'Alpha Project' }));
    const groups = groupSessions([a], 'all', 'project', 'all', [], map);
    expect(groups.find((g) => g.key === 'PA')?.label).toBe('Alpha Project');
  });
});

describe('withEmptyProjectGroups', () => {
  const dir = [{ machine_id: 'm1', machine_name: null, local_path: '~/code/x' }];
  const principal = (type: 'user' | 'team', id: string) => ({
    type,
    id,
    name: id,
    avatar_image_uri: null,
    emoji: null,
    updated_at: null,
  });

  it('adds a project with no loaded session as an empty group, in project order', () => {
    const a = make({ id: 'a', project: '/x/alpha', project_id: 'PA' });
    const pinned = make({ id: 'p', project: '/x/alpha', project_id: 'PA', pinned_at: '2026-01-01T00:00:00.000Z' });
    const groups = groupSessions([a, pinned], 'not_closed', 'project', 'all', ['PB', 'PA']);
    const out = withEmptyProjectGroups(
      groups,
      [proj({ id: 'PA', directories: dir }), proj({ id: 'PB', name: 'Beta', directories: dir })],
      [a, pinned],
      ['PB', 'PA'],
    );
    expect(out.map((g) => g.key)).toEqual(['PINNED', 'PB', 'PA']);
    expect(out[1]).toEqual({ key: 'PB', label: 'Beta', instances: [] });
  });

  it('leaves out a project whose sessions are only filtered out or pinned', () => {
    const running = make({ id: 'r', project: '/x/alpha', project_id: 'PA', status: 'ACTIVE' });
    const pinned = make({ id: 'p', project: '/x/beta', project_id: 'PB', pinned_at: '2026-01-01T00:00:00.000Z' });
    const groups = groupSessions([running, pinned], 'in_review', 'project', 'all', []);
    const out = withEmptyProjectGroups(
      groups,
      [proj({ id: 'PA', directories: dir }), proj({ id: 'PB', directories: dir })],
      [running, pinned],
      [],
    );
    expect(out.map((g) => g.key)).toEqual(['PINNED']);
  });

  it('counts no session the list fetch would not return (archived under Active, deleted)', () => {
    // The last session in PA was just archived, in PB deleted: a live update
    // marked them in the loaded list before the refetch drops them.
    const archived = make({ id: 'a', project: '/x/alpha', project_id: 'PA', status: 'COMPLETED' });
    const deleted = make({ id: 'd', project: '/x/beta', project_id: 'PB', status: 'DELETED' });
    const loaded = [archived, deleted];
    const projects = [proj({ id: 'PA', directories: dir }), proj({ id: 'PB', directories: dir })];
    const groups = groupSessions(loaded, 'not_closed', 'project', 'all', ['PA', 'PB']);
    expect(withEmptyProjectGroups(groups, projects, loaded, ['PA', 'PB'], true).map((g) => g.key)).toEqual([
      'PA',
      'PB',
    ]);
    // A fetch that includes closed sessions really has PA's archived one, so
    // under a filter that hides it PA stays hidden as before; a deleted one is
    // never fetched.
    const done = groupSessions(loaded, 'done', 'project', 'all', ['PA', 'PB']);
    expect(withEmptyProjectGroups(done, projects, loaded, ['PA', 'PB'], false).map((g) => g.key)).toEqual(['PB']);
  });

  it('only adds projects a session can be started in from here', () => {
    const out = withEmptyProjectGroups(
      [],
      [
        proj({ id: 'own', directories: dir }),
        proj({ id: 'archived', directories: dir, is_archived: true }),
        proj({ id: 'no-folder' }),
        proj({ id: 'shared', directories: dir, owner: principal('user', 'u2'), followed: true, role: 'editor' }),
        proj({ id: 'team-editor', directories: dir, owner: principal('team', 't1'), is_team_member: true, role: 'editor' }),
        proj({ id: 'team-viewer', directories: dir, owner: principal('team', 't1'), is_team_member: true, role: 'viewer' }),
      ],
      [],
      [],
    );
    expect(out.map((g) => g.key).sort()).toEqual(['own', 'team-editor']);
  });

  describe("in one machine's section", () => {
    const on = (machine_id: string) => ({ machine_id, machine_name: null, local_path: '~/code/x' });
    const both = proj({ id: 'both', directories: [on('m1'), on('m2')] });
    const onlyM1 = proj({ id: 'only-m1', directories: [on('m1')] });
    const keys = (loaded: AgentInstanceResponse[], machineId: string | null) =>
      withEmptyProjectGroups([], [both, onlyM1], loaded, ['both', 'only-m1'], true, machineId).map(
        (g) => g.key,
      );

    it('adds the projects with a folder on that machine, none where there is no machine', () => {
      expect(keys([], 'm1')).toEqual(['both', 'only-m1']);
      expect(keys([], 'm2')).toEqual(['both']);
      expect(keys([], null)).toEqual([]);
    });

    it('counts only the sessions on that machine', () => {
      const running = make({ id: 'r', project: '/x', project_id: 'both', machine_id: 'm1' });
      expect(keys([running], 'm1')).toEqual(['only-m1']);
      expect(keys([running], 'm2')).toEqual(['both']);
    });
  });
});

describe('splitProjectByMachine', () => {
  const on = (id: string, machine_id: string | null, iso: string) =>
    make({ id, machine_id, latest_message_at: iso });
  const ids = (groups: ReturnType<typeof splitProjectByMachine>) =>
    groups.map((g) => [g.machineId, g.instances.map((i) => i.id)]);

  it('keeps a one-machine project whole, machine-less sessions included', () => {
    const list = [
      on('a', 'm1', '2026-01-03T00:00:00.000Z'),
      on('legacy', null, '2026-01-02T00:00:00.000Z'),
      on('b', 'm1', '2026-01-01T00:00:00.000Z'),
    ];
    expect(ids(splitProjectByMachine(list))).toEqual([['m1', ['a', 'legacy', 'b']]]);
    expect(spansMachines(list)).toBe(false);
  });

  it('names the machine even when the newest session has none', () => {
    const list = [on('legacy', null, '2026-01-02T00:00:00.000Z'), on('a', 'm1', '2026-01-01T00:00:00.000Z')];
    expect(splitProjectByMachine(list)[0].machineId).toBe('m1');
  });

  it('is one machine-less group when no session has a machine', () => {
    const list = [on('a', null, '2026-01-01T00:00:00.000Z')];
    expect(ids(splitProjectByMachine(list))).toEqual([[null, ['a']]]);
  });

  it('splits by machine, newest machine first, machine-less last', () => {
    const list = [
      on('a1', 'mA', '2026-01-05T00:00:00.000Z'),
      on('b1', 'mB', '2026-01-04T00:00:00.000Z'),
      on('legacy', null, '2026-01-03T00:00:00.000Z'),
      on('a2', 'mA', '2026-01-02T00:00:00.000Z'),
    ];
    expect(spansMachines(list)).toBe(true);
    expect(ids(splitProjectByMachine(list))).toEqual([
      ['mA', ['a1', 'a2']],
      ['mB', ['b1']],
      [null, ['legacy']],
    ]);
  });

  it('puts this computer first', () => {
    const list = [on('a', 'mA', '2026-01-05T00:00:00.000Z'), on('b', 'mB', '2026-01-04T00:00:00.000Z')];
    expect(splitProjectByMachine(list, 'mB').map((g) => g.machineId)).toEqual(['mB', 'mA']);
    // A machine the project has no session on changes nothing.
    expect(splitProjectByMachine(list, 'mC').map((g) => g.machineId)).toEqual(['mA', 'mB']);
  });

  it('lets each machine list the same folder as its own checkout', () => {
    // `~/app` on two machines: two main checkouts, and a worktree folder that
    // exists on one machine only is judged by that machine's git list alone.
    const mainA = make({ id: 'mainA', machine_id: 'mA', project: '~/app' });
    const mainB = make({ id: 'mainB', machine_id: 'mB', project: '~/app' });
    const wtB = make({ id: 'wtB', machine_id: 'mB', project: '~/wt/x/app', worktree_name: 'x' });
    const [a, b] = splitProjectByMachine([mainA, mainB, wtB]);
    const splitA = splitProjectByWorktree(a.instances, []);
    const splitB = splitProjectByWorktree(b.instances, [
      { path: '/home/u/wt/x/app', display_path: '~/wt/x/app', branch: 'x', managed: true },
    ]);
    expect(splitA.mainInstances.map((i) => i.id)).toEqual(['mainA']);
    expect(splitA.worktrees).toEqual([]);
    expect(splitB.mainInstances.map((i) => i.id)).toEqual(['mainB']);
    expect(splitB.worktrees.map((w) => [w.branch, w.missing])).toEqual([['x', false]]);
  });
});

describe('sessionsByMachine', () => {
  const on = (id: string, machine_id: string | null, iso: string) =>
    make({ id, machine_id, latest_message_at: iso });
  const order = (sections: ReturnType<typeof sessionsByMachine>) =>
    sections.map((s) => [s.machineId, s.instances.map((i) => i.id)]);

  it('follows the machine order, whatever the sessions\' activity; machine-less last', () => {
    const list = [
      on('off-new', 'off', '2026-01-09T00:00:00.000Z'),
      on('none', null, '2026-01-08T00:00:00.000Z'),
      on('b-new', 'b', '2026-01-07T00:00:00.000Z'),
      on('a', 'a', '2026-01-02T00:00:00.000Z'),
      on('b-old', 'b', '2026-01-01T00:00:00.000Z'),
    ];
    expect(order(sessionsByMachine(list, ['a', 'off', 'b']))).toEqual([
      ['a', ['a']],
      ['off', ['off-new']],
      ['b', ['b-new', 'b-old']],
      [null, ['none']],
    ]);
  });

  it('puts a machine missing from the order after the known ones, by id', () => {
    const list = [
      on('z', 'z', '2026-01-03T00:00:00.000Z'),
      on('none', null, '2026-01-02T00:00:00.000Z'),
      on('y', 'y', '2026-01-02T00:00:00.000Z'),
      on('k', 'known', '2026-01-01T00:00:00.000Z'),
    ];
    expect(order(sessionsByMachine(list, ['known']))).toEqual([
      ['known', ['k']],
      ['y', ['y']],
      ['z', ['z']],
      [null, ['none']],
    ]);
    // Not loaded yet: still a fixed order, not one by activity.
    expect(order(sessionsByMachine(list, [])).map(([id]) => id)).toEqual([
      'known',
      'y',
      'z',
      null,
    ]);
  });

  it('adds a machine that has only a project folder, in its place in the order', () => {
    const folder = (machine_id: string) => ({ machine_id, machine_name: null, local_path: '~/x' });
    const projects = [proj({ id: 'P', directories: [folder('a'), folder('b')] })];
    const list = [on('b1', 'b', '2026-01-01T00:00:00.000Z')];
    expect(order(sessionsByMachine(list, ['a', 'b', 'bare'], projects))).toEqual([
      ['a', []],
      ['b', ['b1']],
    ]);
  });
});

describe('machineSectionOrder', () => {
  const m = (machine_id: string, position: number | null = null) => ({ machine_id, position });

  it('puts this computer first while nothing is ranked', () => {
    expect(machineSectionOrder([m('c'), m('b'), m('local'), m('a')], 'local')).toEqual([
      'local',
      'c',
      'b',
      'a',
    ]);
  });

  it('keeps the list order once the owner has one, this computer included', () => {
    expect(
      machineSectionOrder([m('b', 0), m('local', 1), m('a', 2), m('new')], 'local'),
    ).toEqual(['b', 'local', 'a', 'new']);
  });

  it('is empty before the list loads', () => {
    expect(machineSectionOrder(undefined, 'local')).toEqual([]);
  });
});

describe('rankMachines', () => {
  it('ranks the given ids first, numbered, and leaves the rest unranked in place', () => {
    const list = [
      { machine_id: 'a', position: 0 },
      { machine_id: 'b', position: null },
      { machine_id: 'c', position: null },
      { machine_id: 'd', position: 1 },
    ];
    expect(rankMachines(list, ['c', 'a'])).toEqual([
      { machine_id: 'c', position: 0 },
      { machine_id: 'a', position: 1 },
      { machine_id: 'b', position: null },
      { machine_id: 'd', position: null },
    ]);
  });
});

describe('splitProjectByWorktree (git-driven)', () => {
  const at = (iso: string) => ({ latest_message_at: iso });
  const wt = (path: string, branch: string, managed = true, extra: Partial<LiveWorktree> = {}) =>
    ({ path, branch, managed, ...extra });

  it('separates main-checkout sessions from worktree sessions by folder', () => {
    const main = make({ id: 'main', project: '~/app', ...at('2026-01-04T00:00:00.000Z') });
    const a = make({ id: 'a', project: '~/vicoa/workspaces/app-worktrees/brave/app', worktree_name: 'brave', ...at('2026-01-03T00:00:00.000Z') });
    const b = make({ id: 'b', project: '~/vicoa/workspaces/app-worktrees/calm/app', worktree_name: 'calm', ...at('2026-01-02T00:00:00.000Z') });

    const { mainInstances, worktrees } = splitProjectByWorktree(
      [main, a, b],
      [
        wt('/home/u/vicoa/workspaces/app-worktrees/brave/app', 'brave', true, { display_path: '~/vicoa/workspaces/app-worktrees/brave/app' }),
        wt('/home/u/vicoa/workspaces/app-worktrees/calm/app', 'calm', true, { display_path: '~/vicoa/workspaces/app-worktrees/calm/app' }),
      ],
    );

    expect(mainInstances.map((i) => i.id)).toEqual(['main']);
    expect(worktrees.map((w) => w.branch)).toEqual(['brave', 'calm']);
    expect(worktrees.map((w) => w.instances.map((i) => i.id))).toEqual([['a'], ['b']]);
    expect(worktrees.every((w) => !w.missing)).toBe(true);
  });

  it('shows a worktree with no sessions (#4)', () => {
    const main = make({ id: 'main', project: '~/app' });

    const { worktrees } = splitProjectByWorktree(
      [main],
      [wt('/abs/empty/app', 'empty')],
    );

    expect(worktrees.map((w) => w.branch)).toEqual(['empty']);
    expect(worktrees[0].instances).toEqual([]);
    expect(worktrees[0].path).toBe('/abs/empty/app');
    expect(worktrees[0].missing).toBe(false);
  });

  it('carries upstream and head from git, only for a folder git still has', () => {
    const live = make({ id: 'live', project: '~/wt/live', worktree_name: 'happy' });
    const gone = make({ id: 'gone', project: '~/wt/gone', worktree_name: 'calm' });

    const { worktrees } = splitProjectByWorktree(
      [live, gone],
      [
        wt('/home/u/wt/live', 'happy', true, { display_path: '~/wt/live', upstream: 'cli-version', head: 'abc123' }),
        wt('/home/u/wt/gone', 'calm', true, { display_path: '~/wt/gone', upstream: 'calm', head: 'def456', prunable: true }),
        wt('/home/u/wt/empty', 'empty', true, { upstream: '', head: '789abc' }),
      ],
    );

    const byBranch = Object.fromEntries(worktrees.map((w) => [w.branch, w]));
    expect(byBranch.happy).toMatchObject({ upstream: 'cli-version', head: 'abc123' });
    // A pruned checkout's last head says nothing about a PR now.
    expect(byBranch.calm.missing).toBe(true);
    expect(byBranch.calm.upstream).toBeUndefined();
    expect(byBranch.calm.head).toBeUndefined();
    expect(byBranch.empty).toMatchObject({ upstream: '', head: '789abc' });
  });

  it('carries the branch a detached worktree is rebasing, with or without sessions', () => {
    const live = make({ id: 'live', project: '~/wt/live', worktree_name: 'happy' });

    const { worktrees } = splitProjectByWorktree(
      [live],
      [
        wt('/home/u/wt/live', '', true, { display_path: '~/wt/live', head: 'abc123', rebasing_branch: 'happy' }),
        wt('/home/u/wt/empty', '', true, { head: 'def456', rebasing_branch: 'calm' }),
        wt('/home/u/wt/plain', '', true, { head: '789abc', rebasing_branch: '' }),
      ],
    );

    const byPath = Object.fromEntries(worktrees.map((w) => [w.path, w]));
    // Git reports all three detached; only the rebasing ones name a branch.
    expect(byPath['~/wt/live']).toMatchObject({ branch: '', rebasingBranch: 'happy' });
    expect(byPath['/home/u/wt/empty']).toMatchObject({ branch: '', rebasingBranch: 'calm' });
    expect(byPath['/home/u/wt/plain']).toMatchObject({ branch: '', rebasingBranch: '', head: '789abc' });
  });

  it('prefers the home-collapsed display_path for a session-less worktree', () => {
    const { worktrees } = splitProjectByWorktree(
      [],
      [wt('/home/u/wt/app', 'empty', true, { display_path: '~/wt/app' })],
    );

    // The daemon expands `~` in every path RPC, and this is the form a session
    // started there will register — so the node's identity is stable over time.
    expect(worktrees[0].path).toBe('~/wt/app');
  });

  it('keeps a removed worktree session under its own node, flagged missing — never jumps to main', () => {
    const main = make({ id: 'main', project: '~/app', ...at('2026-01-05T00:00:00.000Z') });
    const orphan = make({ id: 'orphan', project: '~/gone/app', worktree_name: 'deleted', ...at('2026-01-04T00:00:00.000Z') });
    const live = make({ id: 'live', project: '~/live/app', worktree_name: 'brave', ...at('2026-01-03T00:00:00.000Z') });

    const { mainInstances, worktrees } = splitProjectByWorktree(
      [main, orphan, live],
      [wt('/home/u/live/app', 'brave', true, { display_path: '~/live/app' })], // git no longer lists `~/gone/app`
    );

    // The orphan does NOT fold into main; it keeps its own worktree node,
    // ordered by recency ahead of the still-live `brave`.
    expect(mainInstances.map((i) => i.id)).toEqual(['main']);
    expect(worktrees.map((w) => w.branch)).toEqual(['deleted', 'brave']);
    const deleted = worktrees.find((w) => w.branch === 'deleted');
    expect(deleted?.instances.map((i) => i.id)).toEqual(['orphan']);
    expect(deleted?.path).toBe('~/gone/app'); // path derived from the session cwd
    expect(deleted?.missing).toBe(true);
    expect(worktrees.find((w) => w.branch === 'brave')?.missing).toBe(false);
  });

  it('treats a prunable registration (folder gone, git entry left) as missing', () => {
    const s = make({ id: 's', project: '~/wt/app', worktree_name: 'featX' });

    const { worktrees } = splitProjectByWorktree(
      [s],
      [wt('/home/u/wt/app', 'featX', true, { display_path: '~/wt/app', prunable: true })],
    );

    expect(worktrees).toHaveLength(1);
    expect(worktrees[0].missing).toBe(true);
    expect(worktrees[0].instances.map((i) => i.id)).toEqual(['s']);
  });

  it('never flags missing without a git list', () => {
    const s = make({ id: 's', project: '~/gone/app', worktree_name: 'deleted' });

    const { worktrees } = splitProjectByWorktree([s], null);

    expect(worktrees[0].missing).toBe(false);
  });

  it('only calls a folder missing when the list was fetched knowing it', () => {
    // A "new worktree" session arrives right after the daemon created its
    // folder — the list on hand predates it, so it must not read as deleted.
    const fresh = make({ id: 'fresh', project: '~/wt/new/app', worktree_name: 'new' });
    const gone = make({ id: 'gone', project: '~/wt/old/app', worktree_name: 'old' });
    const judgeable = new Set(['~/wt/old/app']); // what the fetch was issued against

    const { worktrees } = splitProjectByWorktree([fresh, gone], [], judgeable);

    expect(worktrees.find((w) => w.branch === 'new')?.missing).toBe(false);
    expect(worktrees.find((w) => w.branch === 'old')?.missing).toBe(true);

    // Once refetched with the folder known (and still absent), it is judged.
    const later = splitProjectByWorktree([fresh, gone], [], new Set(['~/wt/new/app', '~/wt/old/app']));
    expect(later.worktrees.every((w) => w.missing)).toBe(true);
  });

  it('keeps a session in its folder when the worktree switched branches, relabelled live', () => {
    const s = make({ id: 's', project: '/abs/wt/app', worktree_name: 'featX', ...at('2026-01-02T00:00:00.000Z') });

    const { mainInstances, worktrees } = splitProjectByWorktree(
      [s],
      [wt('/abs/wt/app', 'featY')], // same folder, git now reports branch featY
    );

    expect(mainInstances).toEqual([]);
    // One node for the folder — the live branch is the label; no phantom
    // empty `featY` node alongside a `featX` one.
    expect(worktrees.map((w) => w.branch)).toEqual(['featY']);
    expect(worktrees[0].instances.map((i) => i.id)).toEqual(['s']);
    expect(worktrees[0].missing).toBe(false);
  });

  it('groups sessions started on different branches of one folder together', () => {
    // Session `old` started on the worktree's original branch; `new` after a
    // `git checkout -b` inside the same folder. Same folder → same group.
    const old = make({ id: 'old', project: '~/vicoa/workspaces/app-worktrees/mellow/app', worktree_name: 'mellow', ...at('2026-01-01T00:00:00.000Z') });
    const fresh = make({ id: 'new', project: '~/vicoa/workspaces/app-worktrees/mellow/app/', worktree_name: 'feat/steer', ...at('2026-01-02T00:00:00.000Z') });

    const withGit = splitProjectByWorktree(
      [fresh, old],
      [wt('/home/u/vicoa/workspaces/app-worktrees/mellow/app', 'feat/steer', true, { display_path: '~/vicoa/workspaces/app-worktrees/mellow/app' })],
    );
    expect(withGit.worktrees).toHaveLength(1);
    expect(withGit.worktrees[0].branch).toBe('feat/steer');
    expect(withGit.worktrees[0].instances.map((i) => i.id)).toEqual(['new', 'old']);

    // Without git the newest session's stored branch labels the folder.
    const withoutGit = splitProjectByWorktree([fresh, old], null);
    expect(withoutGit.worktrees).toHaveLength(1);
    expect(withoutGit.worktrees[0].branch).toBe('feat/steer');
    expect(withoutGit.worktrees[0].instances.map((i) => i.id)).toEqual(['new', 'old']);
  });

  it("hides an agent's own scratch worktree unless a session runs in it", () => {
    const inScratch = make({ id: 's', project: '~/app/.claude/worktrees/used', worktree_name: 'worktree-used' });

    const { worktrees } = splitProjectByWorktree(
      [inScratch],
      [
        wt('/home/u/app/.claude/worktrees/used', 'worktree-used', false, { display_path: '~/app/.claude/worktrees/used' }),
        wt('/home/u/app/.claude/worktrees/idle', 'worktree-idle', false, { display_path: '~/app/.claude/worktrees/idle' }),
      ],
    );

    expect(worktrees.map((w) => w.branch)).toEqual(['worktree-used']);
  });

  it('orders worktrees by most-recent session, empty ones last', () => {
    const stale = make({ id: 'stale', worktree_name: 'aardvark', project: '/abs/a', ...at('2026-01-01T00:00:00.000Z') });
    const fresh = make({ id: 'fresh', worktree_name: 'zebra', project: '/abs/z', ...at('2026-01-09T00:00:00.000Z') });

    const { worktrees } = splitProjectByWorktree(
      [stale, fresh],
      [wt('/abs/a', 'aardvark'), wt('/abs/z', 'zebra'), wt('/abs/e', 'empty')],
    );

    expect(worktrees.map((w) => w.branch)).toEqual(['zebra', 'aardvark', 'empty']);
  });

  it('carries the managed flag from the git list', () => {
    const { worktrees } = splitProjectByWorktree(
      [],
      [wt('/abs/mine', 'mine', true), wt('/elsewhere/ext', 'ext', false)],
    );

    expect(worktrees.find((w) => w.branch === 'mine')?.managed).toBe(true);
    expect(worktrees.find((w) => w.branch === 'ext')?.managed).toBe(false);
  });

  describe('a session started in a subfolder of a worktree', () => {
    const repo = '~/vicoa/workspaces/app-worktrees';
    const abs = '/home/u/vicoa/workspaces/app-worktrees';

    it('joins its worktree’s group, under either spelling of the path, with no empty duplicate', () => {
      const sub = make({ id: 'sub', project: `${repo}/brave/app/apps/web`, worktree_name: 'brave' });
      const listed = [wt(`${abs}/brave/app`, 'brave', true, { display_path: `${repo}/brave/app` })];

      const collapsed = splitProjectByWorktree([sub], listed);
      expect(collapsed.worktrees).toHaveLength(1);
      expect(collapsed.worktrees[0]).toMatchObject({ path: `${repo}/brave/app`, branch: 'brave', missing: false });
      expect(collapsed.worktrees[0].instances.map((i) => i.id)).toEqual(['sub']);

      const absolute = make({ id: 'abs', project: `${abs}/brave/app/apps/web/`, worktree_name: 'brave' });
      const expanded = splitProjectByWorktree([absolute], listed);
      expect(expanded.worktrees).toHaveLength(1);
      expect(expanded.worktrees[0]).toMatchObject({ path: `${abs}/brave/app`, branch: 'brave', missing: false });
      expect(expanded.worktrees[0].instances.map((i) => i.id)).toEqual(['abs']);
    });

    it('shares one group with a session at the worktree’s root', () => {
      const root = make({ id: 'root', project: `${repo}/brave/app`, worktree_name: 'brave', ...at('2026-01-02T00:00:00.000Z') });
      const sub = make({ id: 'sub', project: `${repo}/brave/app/apps/web`, worktree_name: 'brave', ...at('2026-01-03T00:00:00.000Z') });

      const { worktrees } = splitProjectByWorktree(
        [sub, root],
        [wt(`${abs}/brave/app`, 'brave', true, { display_path: `${repo}/brave/app` })],
      );

      expect(worktrees).toHaveLength(1);
      expect(worktrees[0].path).toBe(`${repo}/brave/app`);
      expect(worktrees[0].instances.map((i) => i.id)).toEqual(['sub', 'root']);
    });

    it('matches at a path boundary only, and a subfolder of a gone worktree stays missing', () => {
      const inWt = make({ id: 'in', project: '/x/wt/apps', worktree_name: 'feat', ...at('2026-01-03T00:00:00.000Z') });
      const inWt2 = make({ id: 'gone', project: '/x/wt2/apps', worktree_name: 'feat-2', ...at('2026-01-02T00:00:00.000Z') });

      const { worktrees } = splitProjectByWorktree([inWt, inWt2], [wt('/x/wt', 'feat')]);

      expect(worktrees.map((w) => [w.path, w.branch, w.missing, w.instances.map((i) => i.id)])).toEqual([
        ['/x/wt', 'feat', false, ['in']],
        ['/x/wt2/apps', 'feat-2', true, ['gone']],
      ]);
    });

    it('joins a worktree nested inside the main checkout’s folder', () => {
      const main = make({ id: 'main', project: '~/app/src' });
      const sub = make({ id: 'sub', project: '~/app/.claude/worktrees/a/src', worktree_name: 'worktree-a' });

      const { mainInstances, worktrees } = splitProjectByWorktree(
        [main, sub],
        [wt('/home/u/app/.claude/worktrees/a', 'worktree-a', false, { display_path: '~/app/.claude/worktrees/a' })],
      );

      expect(mainInstances.map((i) => i.id)).toEqual(['main']);
      expect(worktrees).toHaveLength(1);
      expect(worktrees[0]).toMatchObject({ path: '~/app/.claude/worktrees/a', missing: false });
      expect(worktrees[0].instances.map((i) => i.id)).toEqual(['sub']);
    });

    it('prefers a nested worktree over the one around it, and never folds a gone scratch worktree into it', () => {
      const nested = make({ id: 'nested', project: '/x/wt/.claude/worktrees/b/src', worktree_name: 'worktree-b', ...at('2026-01-03T00:00:00.000Z') });
      const goneNested = make({ id: 'goneNested', project: '/x/wt/.claude/worktrees/c', worktree_name: 'worktree-c', ...at('2026-01-02T00:00:00.000Z') });
      const outer = make({ id: 'outer', project: '/x/wt/lib', worktree_name: 'feat', ...at('2026-01-01T00:00:00.000Z') });

      const { worktrees } = splitProjectByWorktree(
        [nested, goneNested, outer],
        [wt('/x/wt', 'feat'), wt('/x/wt/.claude/worktrees/b', 'worktree-b', false)],
      );

      expect(worktrees.map((w) => [w.path, w.missing, w.instances.map((i) => i.id)])).toEqual([
        ['/x/wt/.claude/worktrees/b', false, ['nested']],
        ['/x/wt/.claude/worktrees/c', true, ['goneNested']],
        ['/x/wt', false, ['outer']],
      ]);
    });

    it('is judged missing by its own folder, under the worktree’s path when git still lists it as prunable', () => {
      const sub = make({ id: 'sub', project: '~/wt/app/apps/web', worktree_name: 'featX' });
      const listed = [wt('/home/u/wt/app', 'featX', true, { display_path: '~/wt/app', prunable: true })];

      const unknown = splitProjectByWorktree([sub], listed, new Set());
      expect(unknown.worktrees).toHaveLength(1);
      expect(unknown.worktrees[0]).toMatchObject({ path: '~/wt/app', missing: false });

      const known = splitProjectByWorktree([sub], listed, new Set(['~/wt/app/apps/web']));
      expect(known.worktrees[0]).toMatchObject({ path: '~/wt/app', missing: true });
      expect(known.worktrees[0].instances.map((i) => i.id)).toEqual(['sub']);
    });

    describe('on Windows (the daemon sends `\\`, git sends `C:/`)', () => {
      const repo = '~\\code\\alpha-worktrees';
      const abs = 'C:/Users/ada/code/alpha-worktrees';
      const listedFeat = wt(`${abs}/feat/alpha`, 'feat', false, { display_path: `${repo}\\feat\\alpha` });
      const rows = (split: ReturnType<typeof splitProjectByWorktree>) =>
        split.worktrees.map((w) => [w.path, w.branch, w.missing, w.instances.map((i) => i.id)]);

      it('joins its worktree’s group under the home, with no empty duplicate', () => {
        const sub = make({ id: 'sub', project: `${repo}\\feat\\alpha\\apps`, worktree_name: 'feat' });
        const root = make({ id: 'root', project: `${repo}\\feat\\alpha`, worktree_name: 'feat', ...at('2026-01-01T00:00:00.000Z') });

        expect(rows(splitProjectByWorktree([sub, root], [listedFeat]))).toEqual([
          [`${repo}\\feat\\alpha`, 'feat', false, ['sub', 'root']],
        ]);
      });

      it('joins it outside the home, keyed by the daemon’s spelling, whatever the drive letter’s case', () => {
        const listed = [wt('D:/work/alpha-worktrees/feat/alpha', 'feat', false, { display_path: 'D:\\work\\alpha-worktrees\\feat\\alpha' })];
        const sub = make({ id: 'sub', project: 'D:\\work\\alpha-worktrees\\feat\\alpha\\apps', worktree_name: 'feat', ...at('2026-01-03T00:00:00.000Z') });
        const root = make({ id: 'root', project: 'D:\\work\\alpha-worktrees\\feat\\alpha', worktree_name: 'feat', ...at('2026-01-02T00:00:00.000Z') });
        const lower = make({ id: 'lower', project: 'd:\\work\\alpha-worktrees\\feat\\alpha\\lib', worktree_name: 'feat', ...at('2026-01-01T00:00:00.000Z') });

        expect(rows(splitProjectByWorktree([sub, root, lower], listed))).toEqual([
          ['D:\\work\\alpha-worktrees\\feat\\alpha', 'feat', false, ['sub', 'root', 'lower']],
        ]);
      });

      it('joins it on a share', () => {
        const listed = [wt('//server/share/alpha-worktrees/feat/alpha', 'feat', false, { display_path: '\\\\server\\share\\alpha-worktrees\\feat\\alpha' })];
        const sub = make({ id: 'sub', project: '\\\\server\\share\\alpha-worktrees\\feat\\alpha\\apps', worktree_name: 'feat' });

        expect(rows(splitProjectByWorktree([sub], listed))).toEqual([
          ['\\\\server\\share\\alpha-worktrees\\feat\\alpha', 'feat', false, ['sub']],
        ]);
      });

      it('matches at a path boundary only, and a subfolder of a gone worktree stays missing', () => {
        const inWt = make({ id: 'in', project: `${repo}\\feat\\alpha\\apps`, worktree_name: 'feat', ...at('2026-01-03T00:00:00.000Z') });
        const inWt2 = make({ id: 'gone', project: `${repo}\\feat-2\\alpha\\apps`, worktree_name: 'feat-2', ...at('2026-01-02T00:00:00.000Z') });

        expect(rows(splitProjectByWorktree([inWt, inWt2], [listedFeat]))).toEqual([
          [`${repo}\\feat\\alpha`, 'feat', false, ['in']],
          [`${repo}\\feat-2\\alpha\\apps`, 'feat-2', true, ['gone']],
        ]);
      });

      it('prefers a nested worktree over the one around it, and never folds a gone scratch worktree into it', () => {
        const nested = make({ id: 'nested', project: `${repo}\\feat\\alpha\\.claude\\worktrees\\b\\src`, worktree_name: 'worktree-b', ...at('2026-01-03T00:00:00.000Z') });
        const goneNested = make({ id: 'goneNested', project: `${repo}\\feat\\alpha\\.claude\\worktrees\\c`, worktree_name: 'worktree-c', ...at('2026-01-02T00:00:00.000Z') });
        const outer = make({ id: 'outer', project: `${repo}\\feat\\alpha\\lib`, worktree_name: 'feat', ...at('2026-01-01T00:00:00.000Z') });

        const split = splitProjectByWorktree(
          [nested, goneNested, outer],
          [
            listedFeat,
            wt(`${abs}/feat/alpha/.claude/worktrees/b`, 'worktree-b', false, { display_path: `${repo}\\feat\\alpha\\.claude\\worktrees\\b` }),
          ],
        );

        expect(rows(split)).toEqual([
          [`${repo}\\feat\\alpha\\.claude\\worktrees\\b`, 'worktree-b', false, ['nested']],
          [`${repo}\\feat\\alpha\\.claude\\worktrees\\c`, 'worktree-c', true, ['goneNested']],
          [`${repo}\\feat\\alpha`, 'feat', false, ['outer']],
        ]);
      });

      it('is judged missing by its own folder when git lists the worktree as prunable', () => {
        const sub = make({ id: 'sub', project: `${repo}\\feat\\alpha\\apps`, worktree_name: 'feat' });
        const listed = [{ ...listedFeat, prunable: true }];

        expect(rows(splitProjectByWorktree([sub], listed, new Set()))).toEqual([
          [`${repo}\\feat\\alpha`, 'feat', false, ['sub']],
        ]);
        expect(rows(splitProjectByWorktree([sub], listed, new Set([`${repo}\\feat\\alpha\\apps`])))).toEqual([
          [`${repo}\\feat\\alpha`, 'feat', true, ['sub']],
        ]);
      });

      it('calls a gone worktree under ~\\vicoa\\workspaces managed', () => {
        const s = make({ id: 's', project: '~\\vicoa\\workspaces\\alpha-worktrees\\feat\\alpha', worktree_name: 'feat' });

        expect(splitProjectByWorktree([s], [])).toMatchObject({ worktrees: [{ managed: true, missing: true }] });
      });
    });

    it('on macOS and Linux, takes a `\\` in a folder’s name as part of the name', () => {
      const inside = make({ id: 'inside', project: '/x/a\\b/apps', worktree_name: 'ab', ...at('2026-01-02T00:00:00.000Z') });
      const beside = make({ id: 'beside', project: '/x/a\\c', worktree_name: 'ac', ...at('2026-01-01T00:00:00.000Z') });

      const { worktrees } = splitProjectByWorktree([inside, beside], [wt('/x/a\\b', 'ab'), wt('/x/a', 'a')]);

      expect(worktrees.map((w) => [w.path, w.missing, w.instances.map((i) => i.id)])).toEqual([
        ['/x/a\\b', false, ['inside']],
        ['/x/a\\c', true, ['beside']],
        ['/x/a', false, []],
      ]);
    });
  });

  describe('baseline (git list not loaded → null)', () => {
    it('groups by the sessions own folder, labelled by worktree_name; main-checkout sessions to main', () => {
      const main = make({ id: 'main', project: '~/app' });
      const w = make({ id: 'w', project: '~/vicoa/workspaces/app-worktrees/brave/app', worktree_name: 'brave' });

      const { mainInstances, worktrees } = splitProjectByWorktree([main, w], null);

      expect(mainInstances.map((i) => i.id)).toEqual(['main']);
      expect(worktrees.map((x) => x.branch)).toEqual(['brave']);
      expect(worktrees[0].path).toBe('~/vicoa/workspaces/app-worktrees/brave/app');
      expect(worktrees[0].managed).toBe(true); // path under ~/vicoa/workspaces
      expect(worktrees[0].instances.map((i) => i.id)).toEqual(['w']);
    });
  });
});

describe('worktreeSessionPaths', () => {
  it('lists the distinct worktree folders, normalized and sorted; main sessions excluded', () => {
    const instances = [
      make({ id: 'b', project: '~/wt/b/app/', worktree_name: 'b' }),
      make({ id: 'a1', project: '~/wt/a/app', worktree_name: 'a' }),
      make({ id: 'a2', project: '~/wt/a/app', worktree_name: 'feat/a2' }), // same folder
      make({ id: 'main', project: '~/app' }),
    ];

    expect(worktreeSessionPaths(instances)).toEqual(['~/wt/a/app', '~/wt/b/app']);
  });
});

describe('normalizeWorktreePath', () => {
  it('drops trailing separators, a Windows folder’s `\\` among them, as spelled otherwise', () => {
    expect(normalizeWorktreePath('~/wt/app/')).toBe('~/wt/app');
    expect(normalizeWorktreePath('~\\wt\\app\\')).toBe('~\\wt\\app');
    expect(normalizeWorktreePath('D:\\work\\app\\\\')).toBe('D:\\work\\app');
    expect(normalizeWorktreePath('C:/Users/ada/app/')).toBe('C:/Users/ada/app');
    expect(normalizeWorktreePath('\\\\server\\share\\app\\')).toBe('\\\\server\\share\\app');
  });

  it('keeps a root, and a `\\` at the end of a macOS or Linux folder’s name', () => {
    expect(normalizeWorktreePath('/')).toBe('/');
    expect(normalizeWorktreePath('C:\\')).toBe('C:\\');
    expect(normalizeWorktreePath('C:\\\\')).toBe('C:\\');
    expect(normalizeWorktreePath('/x/a\\')).toBe('/x/a\\');
  });
});

describe('isAgentScratchWorktree', () => {
  it('knows the scratch folder under either separator', () => {
    expect(isAgentScratchWorktree('/home/u/app/.claude/worktrees/a')).toBe(true);
    expect(isAgentScratchWorktree('C:/Users/ada/app/.claude/worktrees/a')).toBe(true);
    expect(isAgentScratchWorktree('~\\app\\.claude\\worktrees\\a')).toBe(true);
    expect(isAgentScratchWorktree('D:\\work\\app\\.claude\\worktrees\\a')).toBe(true);
  });

  it('is false for other folders, and for a `\\` inside a macOS or Linux name', () => {
    expect(isAgentScratchWorktree('~\\app\\.claude\\agents')).toBe(false);
    expect(isAgentScratchWorktree('/x/app\\.claude\\worktrees\\a')).toBe(false);
  });
});

describe('worktreeListingTarget', () => {
  const meta = (repo_root: string) => ({ repo_root });

  // One project that holds sessions of two repos: the umbrella repo, and the
  // product repo it nests as a checkout of its own. Newest first.
  const twoRepos = (): AgentInstanceResponse[] => [
    make({ id: 'umbrella', project: '~/p/umbrella', instance_metadata: meta('~/p/umbrella') }),
    make({
      id: 'wt-a',
      project: '~/wt/a/app',
      worktree_name: 'a',
      instance_metadata: meta('~/p/umbrella/app'),
    }),
    make({ id: 'app', project: '~/p/umbrella/app', instance_metadata: meta('~/p/umbrella/app') }),
    make({
      id: 'wt-b',
      project: '~/wt/b/app',
      worktree_name: 'b',
      instance_metadata: meta('~/p/umbrella/app'),
    }),
  ];

  it("lists from the repo the worktree sessions belong to, not the newest main session's folder", () => {
    const target = worktreeListingTarget(twoRepos());

    // The newest main-checkout session is in the umbrella repo, which has none
    // of these worktrees: listed from there, every one would read as deleted.
    expect(target.listPath).toBe('~/p/umbrella/app');
    expect(target.mainPath).toBe('~/p/umbrella/app');
    expect(target.repoRoot).toBe('~/p/umbrella/app');
    expect(target.worktreePaths).toEqual(['~/wt/a/app', '~/wt/b/app']);
  });

  it('does not offer another repo’s worktrees to be judged missing', () => {
    const instances = [
      ...twoRepos(),
      make({
        id: 'wt-other',
        project: '~/wt/c/umbrella',
        worktree_name: 'c',
        instance_metadata: meta('~/p/umbrella'),
      }),
    ];

    // Anchored on the repo of the newest worktree session; the umbrella's own
    // worktree is out of this list's reach, so it is not in the judged set.
    const target = worktreeListingTarget(instances);
    expect(target.repoRoot).toBe('~/p/umbrella/app');
    expect(target.worktreePaths).toEqual(['~/wt/a/app', '~/wt/b/app']);
  });

  it('judges a worktree session that carries no repo_root against the anchored repo', () => {
    const instances = [
      ...twoRepos(),
      make({ id: 'old', project: '~/wt/old/app', worktree_name: 'old' }),
    ];

    expect(worktreeListingTarget(instances).worktreePaths).toEqual([
      '~/wt/a/app',
      '~/wt/b/app',
      '~/wt/old/app',
    ]);
  });

  it('is the same repo whichever main-checkout session is newest', () => {
    const appFirst = twoRepos();
    [appFirst[0], appFirst[2]] = [appFirst[2]!, appFirst[0]!]; // the product repo's session leads

    expect(worktreeListingTarget(appFirst)).toEqual(worktreeListingTarget(twoRepos()));
  });

  it('falls back to the newest main-checkout session when no worktree session has a repo_root', () => {
    const instances = [
      make({ id: 'wt', project: '~/wt/a/app', worktree_name: 'a' }),
      make({ id: 'main', project: '~/p/app' }),
    ];

    expect(worktreeListingTarget(instances)).toEqual({
      repoRoot: null,
      listPath: '~/p/app',
      mainPath: '~/p/app',
      worktreePaths: ['~/wt/a/app'],
    });
  });

  it('with only worktree sessions and no repo_root, lists from the newest cwd and has no main path', () => {
    const instances = [make({ id: 'wt', project: '~/wt/a/app', worktree_name: 'a' })];

    expect(worktreeListingTarget(instances)).toEqual({
      repoRoot: null,
      listPath: '~/wt/a/app',
      mainPath: null,
      worktreePaths: ['~/wt/a/app'],
    });
  });

  it('keeps a worktree that exists in the listed repo, and calls only the missing one deleted', () => {
    const instances = twoRepos();
    const target = worktreeListingTarget(instances);
    const live: LiveWorktree[] = [
      {
        path: '/Users/me/wt/a/app',
        display_path: '~/wt/a/app',
        branch: 'a',
        managed: true,
      },
    ];

    const { worktrees } = splitProjectByWorktree(instances, live, new Set(target.worktreePaths));

    expect(worktrees.find((w) => w.path === '~/wt/a/app')?.missing).toBe(false);
    expect(worktrees.find((w) => w.path === '~/wt/b/app')?.missing).toBe(true);
  });
});

describe('groupSessions by project_id', () => {
  it('merges different folder names sharing a project_id, splits shared basenames', () => {
    const laptop = make({ id: 'laptop', project: '/home/me/vicoa', project_id: 'P1' });
    const worktree = make({
      id: 'wt',
      project: '/tmp/ws/vicoa-worktrees/x/vicoa',
      project_id: 'P1',
      worktree_name: 'x',
    });
    // Same basename 'vicoa' but a DIFFERENT project → a separate group.
    const other = make({ id: 'other', project: '/work/vicoa', project_id: 'P2' });

    const groups = groupSessions([laptop, worktree, other], 'all', 'project');
    const p1 = groups.find((g) => g.key === 'P1');
    const p2 = groups.find((g) => g.key === 'P2');
    expect(p1?.instances.map((i) => i.id).sort()).toEqual(['laptop', 'wt']);
    expect(p2?.instances.map((i) => i.id)).toEqual(['other']);
    expect(p1?.label).toBe('vicoa'); // display stays the basename, not the id
  });

  it('drops an archived linked project by its project_id', () => {
    const a = make({ id: 'a', project: '/home/me/alpha', project_id: 'PA' });
    const b = make({ id: 'b', project: '/home/me/beta', project_id: 'PB' });

    const map = projectMap(proj({ id: 'PA', is_archived: true }), proj({ id: 'PB' }));
    const groups = groupSessions([a, b], 'all', 'project', 'all', [], map);
    const ids = groups.flatMap((g) => g.instances.map((i) => i.id));
    expect(ids).toEqual(['b']);
  });
});

describe('projectGroupKey', () => {
  it('prefers project_id, falls back to basename, then no-project sentinel', () => {
    expect(projectGroupKey(make({ project: '/x/alpha', project_id: 'P1' }))).toBe('P1');
    expect(projectGroupKey(make({ project: '/x/alpha' }))).toBe('alpha');
    expect(projectGroupKey(make({ project: null }))).toBe('__no_project__');
  });
});

describe('distinctProjects', () => {
  it('returns {key,label}: project_id when linked, basename otherwise; skips null', () => {
    const list = [
      make({ id: '1', project: '/x/beta' }),
      make({ id: '2', project: '/y/alpha' }),
      make({ id: '3', project: '/z/beta' }), // dup basename, no id → same 'beta' key
      make({ id: '4', project: '/w/gamma', project_id: 'G1' }),
      make({ id: '5', project: null }),
    ];
    expect(distinctProjects(list)).toEqual([
      { key: 'alpha', label: 'alpha' },
      { key: 'beta', label: 'beta' },
      { key: 'G1', label: 'gamma' },
    ]);
  });
});

describe('distinctAgentNames', () => {
  it('returns sorted unique names, skipping nulls', () => {
    const list = [
      make({ id: '1', agent_type_name: 'Codex' }),
      make({ id: '2', agent_type_name: 'Claude Code' }),
      make({ id: '3', agent_type_name: 'Codex' }),
      make({ id: '4', agent_type_name: null }),
    ];
    expect(distinctAgentNames(list)).toEqual(['Claude Code', 'Codex']);
  });
});

describe('matchesSessionFilters', () => {
  const statuses = ['ACTIVE', 'STALE', 'AWAITING_INPUT', 'REVIEWED', 'COMPLETED', 'KILLED'] as const;
  const passing = (filter: Parameters<typeof matchesSessionFilters>[1]) =>
    statuses.filter((status) => matchesSessionFilters(make({ status }), filter));

  it('applies each status filter', () => {
    expect(passing('all')).toEqual([...statuses]);
    expect(passing('not_closed')).toEqual(['ACTIVE', 'STALE', 'AWAITING_INPUT', 'REVIEWED']);
    expect(passing('in_progress')).toEqual(['ACTIVE', 'STALE']);
    expect(passing('in_review')).toEqual(['AWAITING_INPUT']);
    expect(passing('done')).toEqual(['REVIEWED']);
    expect(passing('closed')).toEqual(['COMPLETED', 'KILLED']);
  });

  it('applies the agent filter on top', () => {
    const codex = make({ agent_type_name: 'codex' });
    expect(matchesSessionFilters(codex, 'all', 'all')).toBe(true);
    expect(matchesSessionFilters(codex, 'all', 'codex')).toBe(true);
    expect(matchesSessionFilters(codex, 'all', 'claude')).toBe(false);
    expect(matchesSessionFilters(make({ agent_type_name: 'codex', status: 'COMPLETED' }), 'not_closed', 'codex')).toBe(false);
  });
});

