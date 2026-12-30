import { describe, expect, it } from 'vitest';
import type { SessionHistoryItem } from '@/lib/backend-api';
import { groupByDay, historyAgents, historyRows, shortAge, type HistoryFilter } from '@/lib/session-history';
import { importKey, type ImportableSession } from '@/lib/session-import';
import type { ImportState } from '@/lib/session-import-queue';

const NOW = new Date(2026, 5, 15, 12).getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const ALL: HistoryFilter = { projectId: null, show: 'all', agent: null, agentProfileId: null, search: '' };
const NO_IMPORTS = new Map<string, ImportState>();

function inVicoa(id: string, hoursAgo: number, over: Partial<SessionHistoryItem> = {}): SessionHistoryItem {
  return {
    id,
    name: `Session ${id}`,
    latest_message: null,
    agent_type_name: 'claude code',
    agent_profile_id: null,
    project: '~/work/storefront',
    project_id: 'p1',
    native_session_id: null,
    last_active_at: new Date(NOW - hoursAgo * HOUR).toISOString(),
    ...over,
  };
}

function onMachine(nativeId: string, hoursAgo: number, over: Partial<ImportableSession> = {}): ImportableSession {
  return {
    machineId: 'm1',
    agent: 'codex',
    nativeId,
    title: `Local ${nativeId}`,
    app: null,
    updatedAt: NOW - hoursAgo * HOUR,
    projectId: 'p1',
    projectName: 'storefront',
    ...over,
  };
}

const titles = (rows: { title: string }[]) => rows.map(({ title }) => title);

describe('historyRows', () => {
  it('puts both kinds in one order, last active first', () => {
    const rows = historyRows([inVicoa('a', 1), inVicoa('b', 5)], false, [onMachine('x', 3)], NO_IMPORTS, ALL);
    expect(titles(rows)).toEqual(['Session a', 'Local x', 'Session b']);
    expect(rows.map((row) => row.instanceId)).toEqual(['a', null, 'b']);
  });

  it('holds back a local session from before what the server has sent', () => {
    const local = [onMachine('x', 3), onMachine('y', 50)];
    expect(titles(historyRows([inVicoa('a', 1), inVicoa('b', 5)], true, local, NO_IMPORTS, ALL))).toEqual([
      'Session a',
      'Local x',
      'Session b',
    ]);
    expect(titles(historyRows([inVicoa('a', 1)], false, local, NO_IMPORTS, ALL))).toHaveLength(3);
  });

  it('keeps the row of a session through its import', () => {
    const x = onMachine('x', 3);
    const key = importKey(x);
    const importing = historyRows([], false, [x], new Map([[key, { phase: 'importing' }]]), ALL);
    expect(importing).toMatchObject([{ key, importing: true, instanceId: null }]);

    const done = new Map<string, ImportState>([[key, { phase: 'done', instanceId: 'i1' }]]);
    expect(historyRows([], false, [x], done, ALL)).toMatchObject([{ key, importing: false, instanceId: 'i1' }]);
    const listed = historyRows([inVicoa('i1', 3)], false, [x], done, ALL);
    expect(listed).toMatchObject([{ key, title: 'Session i1', instanceId: 'i1', local: null }]);
  });

  it('shows a session once when it was imported from somewhere else', () => {
    const local = [onMachine('i1', 3, { agent: 'claude' }), onMachine('thread-2', 4)];
    const items = [inVicoa('i1', 3), inVicoa('i2', 4, { native_session_id: 'thread-2' })];
    expect(titles(historyRows(items, false, local, NO_IMPORTS, ALL))).toEqual(['Session i1', 'Session i2']);
  });

  it('shows only what the filter asks for', () => {
    const local = [
      onMachine('x', 3, { title: 'Fix the cart', app: 'T3 Code' }),
      onMachine('y', 4, { agent: 'opencode', projectId: null, projectName: 'notes' }),
    ];
    const shown = (filter: Partial<HistoryFilter>) =>
      titles(historyRows([], false, local, NO_IMPORTS, { ...ALL, ...filter }));
    expect(shown({ projectId: 'p1' })).toEqual(['Fix the cart']);
    expect(shown({ agent: 'opencode' })).toEqual(['Local y']);
    expect(shown({ search: 'CART t3' })).toEqual(['Fix the cart']);
    expect(shown({ search: 'notes' })).toEqual(['Local y']);
    expect(shown({ search: 'storefront', projectId: 'p1' })).toEqual([]);
    expect(shown({ show: 'archived' })).toEqual([]);
  });

  it('leaves out what is not in Vicoa when it is about one of the agents', () => {
    const rows = historyRows([inVicoa('a', 1)], false, [onMachine('x', 3)], NO_IMPORTS, { ...ALL, agentProfileId: 'scout' });
    expect(titles(rows)).toEqual(['Session a']);
  });

  it("says Schedule, not a project, for a run in an agent's own folder", () => {
    const scheduled = { project: '/Users/ada/vicoa/agents/scout', project_id: null, is_scheduled: true };
    const items = [
      inVicoa('run', 1, scheduled),
      inVicoa('chat', 2, { ...scheduled, is_scheduled: false }),
      inVicoa('run in a project', 3, { is_scheduled: true }),
    ];
    const rows = historyRows(items, false, [], NO_IMPORTS, ALL);
    expect(rows.map((row) => row.fallbackProjectName)).toEqual(['Schedule', null, 'storefront']);
  });

  it('leaves an imported session out of the ones that are not', () => {
    const x = onMachine('x', 3);
    const done = new Map<string, ImportState>([[importKey(x), { phase: 'done', instanceId: 'i1' }]]);
    expect(historyRows([], false, [x], done, { ...ALL, show: 'not-imported' })).toEqual([]);
  });
});

describe('groupByDay', () => {
  it('goes by calendar day, without the empty ones', () => {
    const rows = historyRows(
      [inVicoa('a', 11), inVicoa('b', 13), inVicoa('c', 24 * 6), inVicoa('d', 24 * 29), inVicoa('e', 24 * 40)],
      false,
      [],
      NO_IMPORTS,
      ALL,
    );
    expect(groupByDay(rows, NOW).map(({ label, rows: inDay }) => [label, ...titles(inDay)])).toEqual([
      ['Today', 'Session a'],
      ['Yesterday', 'Session b'],
      ['Last 7 days', 'Session c'],
      ['Last 30 days', 'Session d'],
      ['Older', 'Session e'],
    ]);
    expect(groupByDay(rows.slice(0, 1), NOW)).toHaveLength(1);
  });
});

describe('shortAge', () => {
  it('is an age, then a date', () => {
    expect(shortAge(NOW - 20_000, NOW)).toBe('now');
    expect(shortAge(NOW - 5 * 60_000, NOW)).toBe('5m');
    expect(shortAge(NOW - 3 * HOUR, NOW)).toBe('3h');
    expect(shortAge(NOW - 12 * DAY, NOW)).toBe('12d');
    expect(shortAge(NOW - 60 * DAY, NOW)).toBe('Apr 16');
    expect(shortAge(NOW - 400 * DAY, NOW)).toBe('May 11, 2025');
  });
});

describe('historyAgents', () => {
  it('is one entry an agent, whatever names the server has for it', () => {
    const agents = historyAgents(['Codex', 'claude', 'Claude Code'], [onMachine('x', 1), onMachine('y', 1, { agent: 'opencode' })]);
    expect([...agents]).toEqual([
      ['claude', ['claude', 'Claude Code']],
      ['codex', ['Codex']],
      ['opencode', []],
    ]);
  });
});
