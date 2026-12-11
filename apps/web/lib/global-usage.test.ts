import { describe, expect, test } from 'vitest';

import type { MachineSummary, SessionUsageWindow } from '@/lib/backend-api';
import { groupUsage, usageTargetKey, usageTargets, type UsageReading } from './global-usage';

const NOW = Date.parse('2026-12-11T10:00:00Z');
const FRESH = new Date(NOW - 10_000).toISOString();
const STALE = new Date(NOW - 10 * 60_000).toISOString();

function machine(
  id: string,
  agents: Record<string, boolean> | null,
  opts: { heartbeat?: string | null; capabilities?: string[]; name?: string } = {},
): MachineSummary {
  const metadata: Record<string, unknown> = { capabilities: opts.capabilities ?? ['provider-usage'] };
  if (agents) metadata.available_agents = agents;
  return {
    machine_id: id,
    display_name: opts.name ?? id,
    last_heartbeat_at: opts.heartbeat === undefined ? FRESH : opts.heartbeat,
    metadata,
    recent_directories: [],
  };
}

function win(id: string, used_pct: number, resets_at: string | null = '2026-12-11T13:00:00Z'): SessionUsageWindow {
  return { id, label: id === 'five_hour' ? 'Session' : 'Weekly', used_pct, resets_at };
}

function reading(
  machineId: string,
  provider: string,
  windows: SessionUsageWindow[] | null,
  machineName: string = machineId,
): UsageReading {
  return { machineId, machineName, provider, windows };
}

describe('usageTargets', () => {
  test('asks each online machine about each installed provider that has a fetcher', () => {
    const targets = usageTargets(
      [machine('alpha', { claude: true, codex: true, gemini: true, copilot: false })],
      NOW,
    );
    expect(targets.map(usageTargetKey)).toEqual(['alpha:claude', 'alpha:codex']);
  });

  test('skips offline machines, never-connected machines and machines with no agent list', () => {
    const targets = usageTargets(
      [
        machine('offline', { claude: true }, { heartbeat: STALE }),
        machine('never', { claude: true }, { heartbeat: null }),
        machine('unknown', null),
        machine('beta', { codex: true }),
      ],
      NOW,
    );
    expect(targets.map(usageTargetKey)).toEqual(['beta:codex']);
  });

  test('an old daemon without the capability is asked about Claude only', () => {
    const targets = usageTargets([machine('old', { claude: true, codex: true, copilot: true }, { capabilities: [] })], NOW);
    expect(targets.map(usageTargetKey)).toEqual(['old:claude']);
  });

  test('labels each target with the machine display name', () => {
    const [target] = usageTargets([machine('m-1', { claude: true }, { name: 'Studio' })], NOW);
    expect(target).toEqual({ machineId: 'm-1', machineName: 'Studio', provider: 'claude' });
  });

  test('no machines loaded yet means nothing to ask', () => {
    expect(usageTargets(undefined, NOW)).toEqual([]);
  });
});

describe('groupUsage', () => {
  test('one group per provider in the fixed order, providers with no windows left out', () => {
    const groups = groupUsage([
      reading('alpha', 'copilot', [win('chat', 5)]),
      reading('alpha', 'codex', null),
      reading('alpha', 'claude', [win('five_hour', 40), win('seven_day', 72)]),
    ]);
    expect(groups.map((g) => g.provider)).toEqual(['claude', 'copilot']);
    expect(groups[0].tightest).toBe(72);
    expect(groups[0].accounts).toHaveLength(1);
  });

  test('two machines on the same account merge into one reading with both names', () => {
    const groups = groupUsage([
      reading('alpha', 'claude', [win('five_hour', 40.2), win('seven_day', 72)]),
      // A few seconds later on the other machine: within the margin on every window.
      reading('beta', 'claude', [win('seven_day', 71.9), win('five_hour', 39.8, '2026-12-11T13:00:20Z')]),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].accounts).toHaveLength(1);
    expect(groups[0].accounts[0].machineNames).toEqual(['alpha', 'beta']);
    expect(groups[0].accounts[0].machineIds).toEqual(['alpha', 'beta']);
  });

  test('one account read a little apart (usage moved between the two fetches) stays one, at the higher reading', () => {
    const groups = groupUsage([
      reading('alpha', 'claude', [win('five_hour', 41, '2026-12-11T13:00:00Z'), win('seven_day', 72, '2026-12-15T09:00:00Z')]),
      reading('beta', 'claude', [win('five_hour', 44, '2026-12-11T13:01:30Z'), win('seven_day', 71, '2026-12-15T09:00:00Z')]),
    ]);
    expect(groups[0].accounts).toHaveLength(1);
    expect(groups[0].accounts[0].machineNames).toEqual(['alpha', 'beta']);
    expect(groups[0].accounts[0].windows.map((w) => w.used_pct)).toEqual([44, 72]);
    expect(groups[0].tightest).toBe(72);
  });

  test('resets more than two minutes apart are two accounts, even at the same percent', () => {
    const groups = groupUsage([
      reading('alpha', 'codex', [win('session', 50, '2026-12-11T12:00:00Z')]),
      reading('beta', 'codex', [win('session', 50, '2026-12-11T12:05:00Z')]),
    ]);
    expect(groups[0].accounts).toHaveLength(2);
  });

  test('accounts with the same reset time but different usage stay apart', () => {
    // Every Copilot plan resets at the start of the month.
    const groups = groupUsage([
      reading('alpha', 'copilot', [win('premium_interactions', 23, '2027-01-01T00:00:00Z')]),
      reading('beta', 'copilot', [win('premium_interactions', 80, '2027-01-01T00:00:00Z')]),
    ]);
    expect(groups[0].accounts.map((a) => a.machineNames)).toEqual([['beta'], ['alpha']]);
    expect(groups[0].accounts.map((a) => a.tightest)).toEqual([80, 23]);
  });

  test('windows without reset times match on the percent alone', () => {
    const same = groupUsage([
      reading('alpha', 'copilot', [win('chat', 20.2, null)]),
      reading('beta', 'copilot', [win('chat', 19.8, null)]),
    ]);
    expect(same[0].accounts).toHaveLength(1);
    const apart = groupUsage([
      reading('alpha', 'copilot', [win('chat', 20, null)]),
      reading('beta', 'copilot', [win('chat', 35, null)]),
    ]);
    expect(apart[0].accounts).toHaveLength(2);
  });

  test('two machines on different accounts stay apart, tightest first', () => {
    const groups = groupUsage([
      reading('alpha', 'codex', [win('session', 10, '2026-12-11T12:00:00Z')]),
      reading('beta', 'codex', [win('session', 90, '2026-12-11T14:30:00Z')]),
    ]);
    expect(groups[0].accounts.map((a) => a.machineNames)).toEqual([['beta'], ['alpha']]);
    expect(groups[0].tightest).toBe(90);
  });

  test('two machines with the same name on different accounts stay two accounts, told apart by machine id', () => {
    const groups = groupUsage([
      reading('m-1', 'codex', [win('session', 10, '2026-12-11T12:00:00Z')], 'MacBook-Pro'),
      reading('m-2', 'codex', [win('session', 90, '2026-12-11T14:30:00Z')], 'MacBook-Pro'),
    ]);
    expect(groups[0].accounts.map((a) => a.machineIds)).toEqual([['m-2'], ['m-1']]);
    expect(groups[0].accounts.map((a) => a.machineNames)).toEqual([['MacBook-Pro'], ['MacBook-Pro']]);
  });

  test('nothing to show is an empty list', () => {
    expect(groupUsage([])).toEqual([]);
    expect(groupUsage([reading('alpha', 'claude', [])])).toEqual([]);
  });
});
