import type { MachineSummary, SessionUsageWindow } from '@/lib/backend-api';
import { readAvailableAgents } from '@/lib/desktop-agent-scan';
import { machineDisplayName } from '@/lib/machine-display';
import { machineSupportsProviderUsage, USAGE_PROVIDERS } from '@/lib/provider-usage';
import { isMachineOnline } from '@/lib/session-liveness';

/**
 * Pure logic behind the sidebar's account-wide usage indicator: which
 * (machine, provider) pairs to ask about, and how the answers fold into one
 * row per provider. The hook (`lib/hooks/use-global-usage.ts`) does the
 * fetching; this module is kept free of React and RPC so it can be tested in
 * the node vitest environment.
 *
 * A provider's limits belong to the account its CLI is signed in to, not to
 * the machine, but each machine holds its own credential: two machines on the
 * same account report that account's windows, two on different accounts
 * don't. Readings that look like one account are therefore merged, and the
 * rest are kept apart, each with its machine names.
 */

/** Who to ask: one online machine and one provider installed on it. */
export interface UsageTarget {
  machineId: string;
  machineName: string;
  provider: string;
}

/** What one target answered: its windows, or null when it had none to give. */
export interface UsageReading extends UsageTarget {
  windows: SessionUsageWindow[] | null;
}

/**
 * One account as its machines report it: each window at the highest percent
 * any of them reported, and those machines. Two machines can share a name, so
 * `machineIds` is what identifies the account in a list.
 */
export interface UsageAccount {
  machineIds: string[];
  machineNames: string[];
  windows: SessionUsageWindow[];
  /** Highest `used_pct` across `windows`. */
  tightest: number;
}

/** One provider's row: its accounts, tightest first. */
export interface ProviderUsageGroup {
  provider: string;
  accounts: UsageAccount[];
  /** Highest `used_pct` across every account, for the collapsed meter. */
  tightest: number;
}

/**
 * The pairs to fetch: each online machine × each provider with a fetcher that
 * the machine's daemon reports as installed. Offline machines are skipped (the
 * RPC would only time out), and so are providers other than Claude on a
 * daemon without the `provider-usage` capability: an old daemon only answers
 * the Claude-only legacy RPC, which `fetchProviderUsageWindows` falls back to.
 * A machine that never published `available_agents` is asked about nothing.
 */
export function usageTargets(
  machines: readonly MachineSummary[] | undefined,
  now: number = Date.now(),
): UsageTarget[] {
  const targets: UsageTarget[] = [];
  for (const machine of machines ?? []) {
    if (!isMachineOnline(machine, now)) continue;
    const installed = readAvailableAgents(machine);
    if (!installed) continue;
    const routesRegistry = machineSupportsProviderUsage(machine);
    for (const provider of USAGE_PROVIDERS) {
      if (installed[provider] !== true) continue;
      if (provider !== 'claude' && !routesRegistry) continue;
      targets.push({ machineId: machine.machine_id, machineName: machineDisplayName(machine), provider });
    }
  }
  return targets;
}

// Short names ('Claude', not 'Claude Code'): the limits belong to the
// account's plan, not to one CLI.
const PROVIDER_LABELS: Readonly<Record<string, string>> = {
  claude: 'Claude',
  codex: 'Codex',
  copilot: 'Copilot',
};

export function usageProviderLabel(provider: string): string {
  return PROVIDER_LABELS[provider] ?? provider;
}

/** Stable identity of a target, for state maps and effect dependencies. */
export function usageTargetKey(target: Pick<UsageTarget, 'machineId' | 'provider'>): string {
  return `${target.machineId}:${target.provider}`;
}

function tightestOf(windows: readonly SessionUsageWindow[]): number {
  return windows.reduce((max, w) => Math.max(max, w.used_pct), 0);
}

// Which account a machine is signed in to can't be seen, only what it
// reports. Two machines on one account can answer a little apart: each daemon
// caches its answer for 30 s on its own clock, so while the account is in use
// one reading can be a point or two behind the other. Readings therefore count
// as one account when every window matches within a margin: the same id, a
// percent within 3 points, and a reset time within 2 minutes of the other's
// (or none on either side). The percent can't be left out: every Copilot plan
// resets at the start of the month, so reset times alone would merge different
// accounts. Two accounts that read alike within the margin on every window
// show once, at numbers that hold for both to within 3 points.
const PCT_TOLERANCE = 3;
const RESET_TOLERANCE_MS = 2 * 60_000;

function resetEpoch(window: SessionUsageWindow): number | null {
  if (!window.resets_at) return null;
  const at = new Date(window.resets_at).getTime();
  return Number.isNaN(at) ? null : at;
}

function sameAccount(a: readonly SessionUsageWindow[], b: readonly SessionUsageWindow[]): boolean {
  if (a.length !== b.length) return false;
  const byId = new Map(b.map((w) => [w.id, w]));
  return a.every((w) => {
    const other = byId.get(w.id);
    if (!other) return false;
    if (Math.abs(w.used_pct - other.used_pct) > PCT_TOLERANCE) return false;
    const resetA = resetEpoch(w);
    const resetB = resetEpoch(other);
    if (resetA === null || resetB === null) return resetA === resetB;
    return Math.abs(resetA - resetB) <= RESET_TOLERANCE_MS;
  });
}

// One account, two answers: each window keeps the higher percent, the one
// closer to the limit.
function higherPerWindow(
  kept: readonly SessionUsageWindow[],
  incoming: readonly SessionUsageWindow[],
): SessionUsageWindow[] {
  const byId = new Map(incoming.map((w) => [w.id, w]));
  return kept.map((w) => {
    const other = byId.get(w.id);
    return other && other.used_pct > w.used_pct ? other : w;
  });
}

/**
 * Fold readings into one group per provider, in `USAGE_PROVIDERS` order.
 * Readings with no windows are dropped, and a provider with none left is
 * absent, so a provider that isn't signed in (or has no plan limits) shows
 * nothing rather than an empty row.
 */
export function groupUsage(readings: readonly UsageReading[]): ProviderUsageGroup[] {
  const groups: ProviderUsageGroup[] = [];
  for (const provider of USAGE_PROVIDERS) {
    const found: UsageAccount[] = [];
    for (const reading of readings) {
      const windows = reading.windows;
      if (reading.provider !== provider || !windows || windows.length === 0) continue;
      const existing = found.find((account) => sameAccount(account.windows, windows));
      if (existing) {
        existing.machineIds.push(reading.machineId);
        if (!existing.machineNames.includes(reading.machineName)) existing.machineNames.push(reading.machineName);
        existing.windows = higherPerWindow(existing.windows, windows);
        existing.tightest = tightestOf(existing.windows);
        continue;
      }
      found.push({
        machineIds: [reading.machineId],
        machineNames: [reading.machineName],
        windows,
        tightest: tightestOf(windows),
      });
    }
    if (found.length === 0) continue;
    const accounts = found.sort((a, b) => b.tightest - a.tightest);
    groups.push({ provider, accounts, tightest: accounts[0].tightest });
  }
  return groups;
}
