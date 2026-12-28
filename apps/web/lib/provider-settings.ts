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
  source: 'builtin' | 'config';
  installed: boolean;
  models: CachedAgentEntry[];
  entry?: AcpCatalogEntry;
}

export function providersSettingsHref(machineId: string | null): string {
  const params = new URLSearchParams({ tab: 'providers' });
  if (machineId) params.set('machine', machineId);
  return `/dashboard/settings?${params.toString()}`;
}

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

/** A null label drops that id's label. */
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

/** Null when the machine never reported its agents (an old daemon), which is not the same as having none. */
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
  if (status?.signed_in === false) return { text: SIGN_IN_NEEDED, attention: true };
  const count = provider.models.length;
  const version = status?.version ?? status?.check?.version;
  const parts = [
    version ?? (count > 0 || status?.check?.ok ? 'Ready' : 'Installed'),
    count > 0 && `${count} model${count === 1 ? '' : 's'}`,
    status?.latest && 'Update available',
  ];
  return { text: parts.filter(Boolean).join(' · ') };
}

export const SIGN_IN_NEEDED = 'Sign in needed';

export function failedCheckLabel(check: Pick<ProviderCheck, 'auth_required'>): string {
  return check.auth_required ? SIGN_IN_NEEDED : 'Check failed';
}

export function isAgentStatusBusy(statuses: Record<string, AgentStatus> | undefined): boolean {
  return Object.values(statuses ?? {}).some((s) => s.check?.running || s.update?.phase === 'running');
}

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
  /** npx and uvx download the agent themselves, so only they need installing. */
  launcher?: 'Node.js' | 'uv';
  url?: string;
}

export function setupGuideUrl(provider: Pick<MachineProvider, 'id' | 'entry'>): string | undefined {
  return installInfoFor(provider.id)?.docsUrl ?? provider.entry?.install_url;
}

export function installTarget(provider: Pick<MachineProvider, 'id' | 'entry'>): InstallTarget {
  const program = provider.entry?.command[0];
  if (program === 'npx') return { launcher: 'Node.js', url: 'https://nodejs.org/en/download' };
  if (program === 'uvx') return { launcher: 'uv', url: 'https://docs.astral.sh/uv/getting-started/installation/' };
  return { url: setupGuideUrl(provider) };
}
