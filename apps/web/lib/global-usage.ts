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
 * same account report the same reading, two on different accounts don't.
 * Readings are therefore merged when they are the same, and kept apart (each
 * with its machine names) when they differ.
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

/** One account's windows, and every machine that reported exactly them. */
export interface UsageAccount {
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

// Two readings are the same account's when every window matches: the same ids,
// the same whole percent and the same reset minute. Rounding absorbs the few
// seconds between two daemons' fetches; a different account almost never
// lands on the same reset minute for every window.
function readingSignature(windows: readonly SessionUsageWindow[]): string {
  return windows
    .map((w) => {
      const reset = w.resets_at ? new Date(w.resets_at).getTime() : NaN;
      const minute = Number.isNaN(reset) ? '' : String(Math.round(reset / 60_000));
      return `${w.id}=${Math.round(w.used_pct)}@${minute}`;
    })
    .sort()
    .join('|');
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
    const bySignature = new Map<string, UsageAccount>();
    for (const reading of readings) {
      if (reading.provider !== provider || !reading.windows || reading.windows.length === 0) continue;
      const signature = readingSignature(reading.windows);
      const existing = bySignature.get(signature);
      if (existing) {
        if (!existing.machineNames.includes(reading.machineName)) existing.machineNames.push(reading.machineName);
        continue;
      }
      bySignature.set(signature, {
        machineNames: [reading.machineName],
        windows: reading.windows,
        tightest: tightestOf(reading.windows),
      });
    }
    if (bySignature.size === 0) continue;
    const accounts = [...bySignature.values()].sort((a, b) => b.tightest - a.tightest);
    groups.push({ provider, accounts, tightest: accounts[0].tightest });
  }
  return groups;
}
