/**
 * What Settings → Providers shows for one machine, worked out from the agent
 * catalog, the machine's own report of its agents, and its cached model lists.
 */

import {
  customAgentLabel,
  isDeferModelId,
  type AcpCatalogEntry,
  type AgentCatalog,
  type CachedAgentEntry,
} from '@/lib/agent-catalog';
import type { MachineSummary } from '@/lib/backend-api';
import { installInfoFor } from '@/lib/desktop-agent-install';
import { readAvailableAgents } from '@/lib/desktop-agent-scan';
import { readAgentLabels, type AgentStatus, type ProviderCheck } from '@/lib/desktop-provider-config';
import { isMachineOnline } from '@/lib/session-liveness';

export interface MachineProvider {
  id: string;
  label: string;
  /** Built-in (Vicoa ships the integration) or added to this machine's config. */
  source: 'builtin' | 'config';
  installed: boolean;
  /** Models the machine last listed for it, without the ones the agent hides. */
  models: CachedAgentEntry[];
  /** The catalog entry it was added from, when there still is one. */
  entry?: AcpCatalogEntry;
}

/** The provider list for `machineId`; a provider's own page is `providerSetupHref`. */
export function providersSettingsHref(machineId: string | null): string {
  const params = new URLSearchParams({ tab: 'providers' });
  if (machineId) params.set('machine', machineId);
  return `/dashboard/settings?${params.toString()}`;
}

/** The first of `preferred` that is still a machine, else the first one online. */
export function pickMachine(
  machines: readonly MachineSummary[],
  preferred: readonly (string | null)[],
): MachineSummary | null {
  for (const id of preferred) {
    const match = machines.find((m) => m.machine_id === id);
    if (match) return match;
  }
  return machines.find((m) => isMachineOnline(m)) ?? machines[0] ?? null;
}

/**
 * The machine list with one machine's report of its agents replaced, so a row
 * changes as soon as the daemon answers. A null label drops that id's label.
 */
export function withMachineAgents(
  machines: readonly MachineSummary[],
  machineId: string,
  available: Record<string, boolean> | undefined,
  labels: Record<string, string | null> = {},
): MachineSummary[] {
  return machines.map((m) => {
    if (m.machine_id !== machineId) return m;
    const agentLabels = Object.fromEntries(
      Object.entries({ ...readAgentLabels(m), ...labels }).filter(([, label]) => label !== null),
    );
    return {
      ...m,
      metadata: {
        ...m.metadata,
        ...(available && { available_agents: available }),
        agent_labels: agentLabels,
      },
    };
  });
}

/**
 * Every provider the machine has or could have: installed ones first, then the
 * ones someone added whose CLI is missing, then the built-ins it lacks. Null
 * when the machine never reported its agents (an old daemon), which is not the
 * same as having none.
 */
export function machineProviders(
  catalog: AgentCatalog,
  machine: MachineSummary,
  models: Record<string, CachedAgentEntry[]>,
): MachineProvider[] | null {
  const available = readAvailableAgents(machine);
  if (!available) return null;
  const labels = readAgentLabels(machine);
  const entries = new Map((catalog.acp_catalog ?? []).map((e) => [e.id, e] as const));
  const builtinIds = new Set(catalog.agents.map((a) => a.id));

  const provider = (id: string, label: string, source: MachineProvider['source']): MachineProvider => ({
    id,
    label,
    source,
    installed: available[id] === true,
    models: (models[id] ?? []).filter((m) => !m.hidden && !isDeferModelId(m.id)),
    entry: entries.get(id),
  });
  const builtin = catalog.agents.map((a) => provider(a.id, a.label, 'builtin'));
  const added = Object.keys(available)
    .filter((id) => !builtinIds.has(id))
    .sort()
    .map((id) => provider(id, labels[id] ?? entries.get(id)?.label ?? customAgentLabel(id), 'config'));

  return [
    ...[...builtin, ...added].filter((p) => p.installed),
    ...[...added, ...builtin].filter((p) => !p.installed),
  ];
}

/** The line under a provider's name; `attention` when the user has something to fix. */
export function providerSummary(
  provider: Pick<MachineProvider, 'installed' | 'models'>,
  status: AgentStatus | undefined,
): { text: string; attention?: true } {
  if (!provider.installed) return { text: 'Not installed' };
  if (status?.update?.phase === 'running') return { text: 'Updating' };
  if (status?.check?.running) return { text: 'Checking' };
  if (status?.check?.ok === false) {
    return { text: failedCheckLabel(status.check), attention: true };
  }
  const count = provider.models.length;
  const version = status?.version ?? status?.check?.version;
  const parts = [
    version ?? (count > 0 || status?.check?.ok ? 'Ready' : 'Installed'),
    count > 0 && `${count} model${count === 1 ? '' : 's'}`,
    status?.latest && 'Update available',
  ];
  return { text: parts.filter(Boolean).join(' · ') };
}

export function failedCheckLabel(check: Pick<ProviderCheck, 'auth_required'>): string {
  return check.auth_required ? 'Sign in needed' : 'Check failed';
}

/** Whether the daemon is still working on something `agent-status` reports. */
export function isAgentStatusBusy(statuses: Record<string, AgentStatus> | undefined): boolean {
  return Object.values(statuses ?? {}).some((s) => s.check?.running || s.update?.phase === 'running');
}

/** Catalog entries the machine does not list yet, narrowed by the search text. */
export function addableProviders(
  catalog: AgentCatalog,
  machine: MachineSummary,
  search: string,
): AcpCatalogEntry[] {
  const present = readAvailableAgents(machine) ?? {};
  const query = search.trim().toLowerCase();
  return (catalog.acp_catalog ?? []).filter(
    (e) =>
      !(e.id in present) &&
      [e.id, e.label, e.description].some((text) => text.toLowerCase().includes(query)),
  );
}

export interface InstallTarget {
  /** Set when the agent itself downloads on first use and only its launcher is missing. */
  launcher?: 'Node.js' | 'uv';
  /** The install guide; absent for an agent written into the config by hand. */
  url?: string;
}

/** The agent's own setup guide: installing it and signing in. */
export function setupGuideUrl(provider: Pick<MachineProvider, 'id' | 'entry'>): string | undefined {
  return installInfoFor(provider.id)?.docsUrl ?? provider.entry?.install_url;
}

/** What to install for a provider the machine lacks, and where its guide is. */
export function installTarget(provider: Pick<MachineProvider, 'id' | 'entry'>): InstallTarget {
  const program = provider.entry?.command[0];
  if (program === 'npx') return { launcher: 'Node.js', url: 'https://nodejs.org/en/download' };
  if (program === 'uvx') return { launcher: 'uv', url: 'https://docs.astral.sh/uv/getting-started/installation/' };
  return { url: setupGuideUrl(provider) };
}
