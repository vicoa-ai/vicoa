import { describe, expect, test } from 'vitest';

import type { MachineSummary, SessionUsageWindow } from '@/lib/backend-api';
import {
  describeSidebarLine,
  groupUsage,
  percentFor,
  shortWindowLabel,
  sidebarLine,
  sidebarWindowKeys,
  toggleSidebarWindow,
  usageTargetKey,
  usageTargets,
  type UsageReading,
} from './global-usage';
import { parseAccount, type ProviderUsageAccount } from './provider-usage';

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
  account: ProviderUsageAccount | null = null,
): UsageReading {
  return { machineId, machineName, provider, windows, account };
}

function named(key: string, label: string | null = null, plan: string | null = null): ProviderUsageAccount {
  return { key, label, plan };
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

describe('groupUsage with named accounts', () => {
  test('one key is one account, however far apart its readings are', () => {
    const groups = groupUsage([
      reading('a', 'claude', [win('five_hour', 40)], 'a', named('k1', 'ada@example.com', 'Max 5x')),
      reading('b', 'claude', [win('five_hour', 55, '2026-12-11T14:00:00Z')], 'b', named('k1')),
    ]);
    expect(groups[0].accounts).toHaveLength(1);
    expect(groups[0].accounts[0]).toMatchObject({
      machineIds: ['a', 'b'],
      key: 'k1',
      label: 'ada@example.com',
      plan: 'Max 5x',
      tightest: 55,
    });
  });

  test('two keys are two accounts, even when their numbers match', () => {
    const groups = groupUsage([
      reading('a', 'copilot', [win('premium', 20)], 'a', named('k1')),
      reading('b', 'copilot', [win('premium', 20)], 'b', named('k2')),
    ]);
    expect(groups[0].accounts.map((a) => a.key)).toEqual(['k1', 'k2']);
  });

  test('an older daemon with no key joins the account its numbers match', () => {
    const groups = groupUsage([
      reading('old', 'codex', [win('five_hour', 30)]),
      reading('new', 'codex', [win('five_hour', 31)], 'new', named('k1', 'ada@example.com')),
      reading('other', 'codex', [win('five_hour', 31)], 'other', named('k2')),
    ]);
    const accounts = groups[0].accounts;
    expect(accounts).toHaveLength(2);
    expect(accounts.find((a) => a.key === 'k1')).toMatchObject({ machineIds: ['old', 'new'], label: 'ada@example.com' });
    expect(accounts.find((a) => a.key === 'k2')?.machineIds).toEqual(['other']);
  });
});

describe('parseAccount', () => {
  test('reads the account beside the limits', () => {
    expect(parseAccount({ account: { key: 'k', label: 'ada@example.com', plan: 'Max 5x' }, limits: {} })).toEqual({
      key: 'k',
      label: 'ada@example.com',
      plan: 'Max 5x',
    });
  });

  test("an older daemon's plan in limits still names the plan", () => {
    expect(parseAccount({ limits: { plan: 'individual_pro', windows: [] } })).toEqual({
      key: null,
      label: null,
      plan: 'Individual Pro',
    });
    expect(parseAccount({ limits: { windows: [] } })).toBeNull();
  });
});

describe('what the sidebar line shows', () => {
  const claude = (session: number, weekly: number) => [
    { id: 'five_hour', label: 'Session', used_pct: session, resets_at: null },
    { id: 'seven_day', label: 'Weekly', used_pct: weekly, resets_at: null },
  ];
  const groups = groupUsage([
    reading('a', 'claude', claude(20, 70), 'a', named('k1')),
    reading('b', 'claude', claude(60, 10), 'b', named('k2')),
    reading('a', 'codex', [{ id: 'session', label: 'Monthly', used_pct: 5, resets_at: null }]),
  ]);

  test("by default each provider shows its tightest window across its accounts", () => {
    expect([...sidebarWindowKeys(null, groups)]).toEqual(['claude:seven_day', 'codex:session']);
  });

  test('the first tick starts from what the line shows, so it adds a window', () => {
    const next = toggleSidebarWindow(null, groups, 'claude:five_hour');
    expect(next).toEqual(['claude:seven_day', 'codex:session', 'claude:five_hour']);
    expect(toggleSidebarWindow(next, groups, 'codex:session')).toEqual(['claude:seven_day', 'claude:five_hour']);
  });

  test('the line shows ticked windows in report order, each at its highest account', () => {
    const line = sidebarLine(groups, new Set(['claude:seven_day', 'claude:five_hour']));
    expect(line).toEqual([
      {
        provider: 'claude',
        windows: [
          { key: 'claude:five_hour', label: 'Session', short: '5h', usedPct: 60 },
          { key: 'claude:seven_day', label: 'Weekly', short: 'wk', usedPct: 70 },
        ],
      },
    ]);
  });

  test('nothing ticked is an empty line', () => {
    expect(sidebarLine(groups, new Set())).toEqual([]);
  });

  test('the line in words, counting up or down', () => {
    const line = sidebarLine(groups, new Set(['claude:seven_day', 'claude:five_hour', 'codex:session']));
    expect(describeSidebarLine(line, 'used')).toBe(
      'Claude Session 60% used, Weekly 70% used; Codex Monthly 5% used',
    );
    expect(describeSidebarLine(line, 'left')).toBe(
      'Claude Session 40% left, Weekly 30% left; Codex Monthly 95% left',
    );
  });
});

describe('labels and percents', () => {
  test('short window names', () => {
    expect(shortWindowLabel({ label: 'Session' })).toBe('5h');
    expect(shortWindowLabel({ label: 'Weekly' })).toBe('wk');
    expect(shortWindowLabel({ label: 'Monthly' })).toBe('mo');
    expect(shortWindowLabel({ label: 'Fable weekly' })).toBe('Fable');
    expect(shortWindowLabel({ label: 'Something else' })).toBe('Something else');
  });

  test('used or left', () => {
    expect(percentFor(30, 'used')).toBe(30);
    expect(percentFor(30, 'left')).toBe(70);
    expect(percentFor(130, 'left')).toBe(0);
  });
});
