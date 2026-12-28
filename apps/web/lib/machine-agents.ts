import { agentAvailability, splitByInstalled, type AgentAvailability } from '@/lib/agent-availability';
import {
  agentById,
  agentPickerLabel,
  catalogWithCachedModels,
  customAgentLabel,
  effortField,
  pickerAgent,
  reconcileAgainst,
  type AgentCatalog,
  type PickerAgent,
  type SessionConfig,
} from '@/lib/agent-catalog';
import type { MachineAgentModelsCache, MachineSummary } from '@/lib/backend-api';
import { readAvailableAgents } from '@/lib/desktop-agent-scan';
import { readAgentLabels } from '@/lib/desktop-provider-config';

export interface AgentEntry {
  id: string;
  label: string;
}

/** `base` with the machine's own lists merged in, plus an entry for each agent
 *  only that machine knows. */
export function machineCatalog(
  base: AgentCatalog,
  machine: MachineSummary | null,
  lists: MachineAgentModelsCache,
): AgentCatalog {
  return catalogWithCachedModels(base, lists.models, { modes: lists.modes, labels: readAgentLabels(machine) });
}

export interface MachineAgents {
  availability: AgentAvailability;
  entries: AgentEntry[];
  installed: AgentEntry[];
  missing: AgentEntry[];
}

export function machineAgents(base: AgentCatalog, catalog: AgentCatalog, machine: MachineSummary | null): MachineAgents {
  const available = readAvailableAgents(machine ?? { metadata: null });
  const availability = agentAvailability(available);
  const labels = readAgentLabels(machine);
  const entries = [
    ...catalog.agents
      // The lists outlive a provider removed from the machine's config.
      .filter(({ id }) => agentById(base, id) || !available || id in available)
      .map(({ id, label }) => ({ id, label: agentPickerLabel(id, label) })),
    ...Object.keys(available ?? {})
      .filter((id) => !agentById(catalog, id))
      .sort()
      .map((id) => ({ id, label: labels[id] || customAgentLabel(id) })),
  ];
  return { availability, entries, ...splitByInstalled(entries, availability) };
}

/** The agent as a picker offers it, on the model and effort it was last used
 *  with. */
export function agentRun(
  catalog: AgentCatalog,
  { id, label }: AgentEntry,
  config: SessionConfig | undefined,
  listsSettled: boolean,
): PickerAgent {
  const agent = agentById(catalog, id);
  if (!agent) return { id, label, models: [], model: null, efforts: [], effort: null };
  const run = reconcileAgainst(config ?? { agent: id }, catalog, { keepUnlistedModel: !listsSettled });
  return pickerAgent(agent, { model: run.model, effort: run[effortField(id)] }, { label, offerDefaultEffort: true });
}
