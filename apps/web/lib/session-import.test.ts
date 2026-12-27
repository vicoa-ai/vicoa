import { beforeEach, describe, expect, it, vi } from 'vitest';

const { callRpc } = vi.hoisted(() => ({ callRpc: vi.fn() }));
vi.mock('@/lib/ws-client', async (original) => ({
  ...(await original<typeof import('@/lib/ws-client')>()),
  getRpcClient: () => ({ callRpc }),
}));

import {
  agoLabel,
  ALL_AGENTS,
  canImportFrom,
  DaemonError,
  importSession,
  listImportableProjects,
  listImportableSessions,
  matchesSearch,
  parseProjects,
  parseSessions,
  projectsOfAgents,
  projectSummary,
  readLocalSession,
  SESSIONS_PER_PROJECT,
  sessionsToImport,
  splitByAge,
  togglePick,
  type ImportableProject,
  type ImportItem,
  type ProjectAgent,
} from '@/lib/session-import';

const NOW = Date.parse('2026-06-15T12:00:00Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function use(over: Partial<ProjectAgent> = {}): ProjectAgent {
  return { agent: 'claude', apps: [], updatedAt: NOW - 2 * HOUR, sessionCount: 1, ...over };
}

function items(agent: string, count: number): ImportItem[] {
  return Array.from({ length: count }, (_, i) => ({
    machineId: 'm1',
    agent,
    nativeId: `${agent}-${i}`,
  }));
}

function project(over: Partial<ImportableProject> = {}): ImportableProject {
  return {
    id: 'p1',
    name: 'storefront',
    projectDir: '/work/storefront',
    agents: [use()],
    sessions: items('claude', 1),
    ...over,
  };
}

beforeEach(() => callRpc.mockReset());

describe('canImportFrom', () => {
  const machine = {
    machine_id: 'm1',
    recent_directories: [],
    last_heartbeat_at: new Date(NOW - 1_000).toISOString(),
    metadata: { capabilities: ['session-import'] },
  };

  it('needs a machine that is online and whose daemon can list by project', () => {
    expect(canImportFrom(machine, NOW)).toBe(true);
    expect(canImportFrom({ ...machine, metadata: { capabilities: ['worktree'] } }, NOW)).toBe(false);
    expect(canImportFrom({ ...machine, metadata: null }, NOW)).toBe(false);
    expect(canImportFrom(machine, NOW + DAY)).toBe(false);
  });
});

describe('parseProjects', () => {
  const raw = {
    id: 'p1',
    project_id: null,
    name: 'storefront',
    project_dir: '/work/storefront',
    agents: [
      {
        agent: 'codex',
        apps: ['T3 Code'],
        updated_at: '2026-06-15T10:00:00Z',
        session_count: 298,
      },
    ],
    sessions: [{ agent: 'codex', native_id: 'c1' }],
  };

  it('reads a project, and links its sessions to its folder', () => {
    expect(parseProjects({ projects: [raw] }, 'm1')).toEqual([
      {
        id: 'p1',
        name: 'storefront',
        projectDir: '/work/storefront',
        agents: [use({ agent: 'codex', apps: ['T3 Code'], sessionCount: 298 })],
        sessions: [
          { machineId: 'm1', agent: 'codex', nativeId: 'c1', projectDir: '/work/storefront' },
        ],
      },
    ]);
  });

  it('drops a project with nothing in it to import', () => {
    expect(parseProjects({ projects: [{ ...raw, sessions: [{ agent: 'codex' }] }] }, 'm1')).toEqual([]);
    expect(parseProjects({ projects: 'nope' }, 'm1')).toEqual([]);
  });
});

describe('parseSessions', () => {
  it('names a session that has no title', () => {
    expect(
      parseSessions(
        {
          sessions: [
            { agent: 'claude', native_id: 'a', title: '', updated_at: '2026-06-15T12:00:00Z' },
            {
              agent: 'codex',
              native_id: 'b',
              title: 'Fix the cart',
              app: 'Orca',
              project_id: 'p1',
              project_name: 'storefront',
              project_dir: '/work/storefront',
            },
            { native_id: 'no agent' },
          ],
        },
        'm1',
      ),
    ).toEqual([
      {
        machineId: 'm1',
        agent: 'claude',
        nativeId: 'a',
        title: 'Untitled session',
        app: null,
        updatedAt: NOW,
        projectId: null,
        projectName: null,
      },
      {
        machineId: 'm1',
        agent: 'codex',
        nativeId: 'b',
        title: 'Fix the cart',
        app: 'Orca',
        updatedAt: 0,
        projectId: 'p1',
        projectName: 'storefront',
        projectDir: '/work/storefront',
      },
    ]);
  });
});

describe('asking the daemon', () => {
  it('asks for as many sessions as a project brings in', async () => {
    callRpc.mockResolvedValue({ projects: [] });
    await listImportableProjects('m1');
    expect(callRpc).toHaveBeenCalledWith('m1', 'list-local-projects', { limit: 20 });
  });

  it('lists one project by its id', async () => {
    callRpc.mockResolvedValue({ sessions: [] });
    await listImportableSessions('m1', 'p1');
    expect(callRpc).toHaveBeenCalledWith('m1', 'list-local-sessions', { project_id: 'p1' });
  });

  it('sends the project folder with an import only when it knows one', async () => {
    callRpc.mockResolvedValue({ agent_instance_id: 'i1' });
    expect(await importSession({ machineId: 'm1', agent: 'claude', nativeId: 'a', projectDir: '/w' })).toBe('i1');
    await importSession({ machineId: 'm1', agent: 'claude', nativeId: 'a' });
    expect(callRpc.mock.calls.map((call) => call[2])).toEqual([
      { agent: 'claude', native_id: 'a', project_dir: '/w' },
      { agent: 'claude', native_id: 'a' },
    ]);
  });

  it('reads a session a page at a time', async () => {
    callRpc.mockResolvedValue({
      session: { title: 'Fix the cart', cwd: '/work/storefront' },
      config: { model: 'claude-opus-5-6' },
      messages: [
        { index: 4, sender: 'user', content: 'Hi', created_at: '2026-06-15T12:00:00Z' },
        {
          index: 5,
          sender: 'agent',
          content: 'Hello',
          created_at: '2026-06-15T12:00:01Z',
          message_metadata: { tool: 'Read' },
        },
      ],
      has_more: true,
      vicoa_instance_id: null,
    });
    const item = { machineId: 'm1', agent: 'claude', nativeId: 'a', projectDir: '/w' };
    expect(await readLocalSession(item)).toEqual({
      title: 'Fix the cart',
      cwd: '/work/storefront',
      config: { model: 'claude-opus-5-6' },
      messages: [
        { index: 4, sender: 'user', content: 'Hi', createdAt: '2026-06-15T12:00:00Z', metadata: null },
        {
          index: 5,
          sender: 'agent',
          content: 'Hello',
          createdAt: '2026-06-15T12:00:01Z',
          metadata: { tool: 'Read' },
        },
      ],
      hasOlder: true,
      instanceId: null,
    });
    await readLocalSession(item, 4);
    expect(callRpc.mock.calls).toEqual([
      ['m1', 'read-local-session', { agent: 'claude', native_id: 'a' }],
      ['m1', 'read-local-session', { agent: 'claude', native_id: 'a', before: 4 }],
    ]);
  });

  it('throws what the daemon says went wrong', async () => {
    callRpc.mockResolvedValue({ error: 'The session file is gone' });
    await expect(listImportableProjects('m1')).rejects.toThrow(
      new DaemonError('The session file is gone'),
    );
  });
});

describe('picking agents', () => {
  const agents = ['claude', 'codex', 'pi'];

  it('adds up, and is every agent again once all are ticked', () => {
    const one = togglePick(ALL_AGENTS, 'codex', agents);
    expect([...one]).toEqual(['codex']);
    const two = togglePick(one, 'claude', agents);
    expect([...two]).toEqual(['codex', 'claude']);
    expect(togglePick(two, 'pi', agents)).toBe(ALL_AGENTS);
    expect([...togglePick(two, 'codex', agents)]).toEqual(['claude']);
    expect(togglePick(one, 'codex', agents).size).toBe(0);
  });

  const both = project({
    id: 'both',
    agents: [
      use({ sessionCount: 40 }),
      use({ agent: 'codex', apps: ['T3 Code'], updatedAt: NOW - 5 * DAY, sessionCount: 3 }),
    ],
    sessions: [...items('claude', 20), ...items('codex', 3)],
  });
  const codexOnly = project({
    id: 'codex-only',
    agents: [use({ agent: 'codex', updatedAt: NOW - DAY })],
    sessions: items('codex', 1),
  });

  it('shows a project as if the other agents had nothing in it', () => {
    const [first, second] = projectsOfAgents([both, codexOnly], new Set(['codex']));
    expect([first.id, second.id]).toEqual(['codex-only', 'both']);
    expect(projectSummary(second, NOW)).toBe('3 sessions · T3 Code · 5d ago');
    expect(sessionsToImport(second)).toEqual(items('codex', 3));
    expect(projectsOfAgents([both, codexOnly], new Set(['claude']))).toHaveLength(1);
  });

  it('leaves the list alone when no agent is picked', () => {
    expect(projectsOfAgents([both, codexOnly], ALL_AGENTS)).toEqual([both, codexOnly]);
  });

  it('imports the latest across the picked agents, not the latest of each', () => {
    expect(sessionsToImport(both)).toEqual(items('claude', SESSIONS_PER_PROJECT));
    expect(projectSummary(both, NOW)).toBe('Latest 20 of 43 sessions · T3 Code · 2h ago');
  });
});

describe('matchesSearch', () => {
  const session = {
    ...items('codex', 1)[0],
    title: 'Fix the cart total',
    app: 'T3 Code',
    updatedAt: NOW,
    projectId: null,
    projectName: null,
  };

  it('finds words of the title and the app, in any order', () => {
    expect(matchesSearch(session, '')).toBe(true);
    expect(matchesSearch(session, 'TOTAL cart')).toBe(true);
    expect(matchesSearch(session, 't3 code')).toBe(true);
    expect(matchesSearch(session, 'cart refund')).toBe(false);
    expect(matchesSearch({ ...session, app: null }, 't3')).toBe(false);
  });
});

describe('splitByAge', () => {
  it('folds what is older than 30 days', () => {
    const fresh = project({ id: 'fresh', agents: [use({ updatedAt: NOW - 30 * DAY })] });
    const old = project({ id: 'old', agents: [use({ updatedAt: NOW - 31 * DAY })] });
    expect(splitByAge([fresh, old], NOW)).toEqual({ recent: [fresh], older: [old] });
  });
});

describe('agoLabel', () => {
  it.each([
    [30_000, 'just now'],
    [5 * 60_000, '5m ago'],
    [2 * HOUR, '2h ago'],
    [6 * DAY, '6d ago'],
    [21 * DAY, '3w ago'],
    [30 * DAY, '1mo ago'],
    [400 * DAY, '1y ago'],
    [-HOUR, 'just now'],
  ])('%d ms is "%s"', (ms, label) => {
    expect(agoLabel(NOW - ms, NOW)).toBe(label);
  });
});

describe('projectSummary', () => {
  it('counts the sessions, names the app and the last use', () => {
    expect(projectSummary(project(), NOW)).toBe('1 session · 2h ago');
    expect(projectSummary(project({ agents: [use({ apps: ['T3 Code'] })] }), NOW)).toBe('1 session · T3 Code · 2h ago');
  });

  it('says so when only the latest are imported', () => {
    expect(projectSummary(project({ agents: [use({ sessionCount: 298 })] }), NOW)).toBe(
      'Latest 1 of 298 sessions · 2h ago',
    );
  });
});
