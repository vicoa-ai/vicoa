import { useMemo, useState } from 'react';

import type { AgentModelPickerProps, RunPick } from '@/components/dashboard/agent-model-picker';
import {
  AGENT_CATALOG_FALLBACK,
  agentById,
  loadPersistedSelection,
  reconcileAgainst,
  type SessionConfig,
} from '@/lib/agent-catalog';
import { startModes } from '@/lib/agent-modes';
import { configAfterPick, modeField } from '@/lib/agent-switch';
import { getBackendAPI, type MachineSummary } from '@/lib/backend-api';
import { NO_LISTS, useMachineAgentModels } from '@/lib/hooks/use-machine-agent-models';
import { agentRun, machineAgents, machineCatalog, type AgentEntry } from '@/lib/machine-agents';

export interface RunPicker {
  /** `value` as `machine` can run it. */
  config: SessionConfig;
  run: Pick<AgentModelPickerProps, 'current' | 'agents' | 'onPick'>;
  missingAgents: readonly AgentEntry[];
  modes: { value: string; label: string }[];
  mode: string | null;
  onPickMode: (mode: string) => void;
}

/** The agent, model, effort and mode something is about to start with, for
 *  `<AgentModelPicker>` and the mode chip beside it. */
export function useRunPicker({
  machine,
  value,
  onChange,
}: {
  /** Where it will run, for what is installed there. */
  machine: MachineSummary | null;
  value: SessionConfig;
  onChange: (next: SessionConfig) => void;
}): RunPicker {
  const api = useMemo(() => getBackendAPI(true), []);
  const [lastUsed] = useState(() => loadPersistedSelection().perAgent);
  const lists = useMachineAgentModels(api, machine?.machine_id ?? null);
  const listsSettled = lists !== null;
  const catalog = useMemo(() => machineCatalog(AGENT_CATALOG_FALLBACK, machine, lists ?? NO_LISTS), [machine, lists]);
  const { entries, installed, missing } = useMemo(
    () => machineAgents(AGENT_CATALOG_FALLBACK, catalog, machine),
    [catalog, machine],
  );
  const config = useMemo(
    () => reconcileAgainst(value, catalog, { keepUnlistedModel: !listsSettled }),
    [value, catalog, listsSettled],
  );
  const { current, agents } = useMemo(() => {
    const runOf = (entry: AgentEntry) =>
      agentRun(catalog, entry, entry.id === config.agent ? config : lastUsed[entry.id], listsSettled);
    const chosen = entries.find(({ id }) => id === config.agent) ?? { id: config.agent, label: config.agent };
    return { current: runOf(chosen), agents: installed.map(runOf) };
  }, [catalog, entries, installed, config, lastUsed, listsSettled]);

  const agent = agentById(catalog, config.agent);
  const field = modeField(agent);
  return {
    config,
    run: {
      current,
      agents,
      onPick: (pick: RunPick) => onChange(configAfterPick(config, pick, { catalog, lastUsed })),
    },
    missingAgents: missing,
    modes: startModes(agent, config.model).map(({ id, label }) => ({ value: id, label })),
    mode: config[field] ?? null,
    onPickMode: (mode) => onChange({ ...config, [field]: mode }),
  };
}
