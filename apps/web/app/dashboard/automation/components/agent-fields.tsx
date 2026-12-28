'use client';

import { useMemo, useState } from 'react';

import { AgentModelPicker, type RunPick } from '@/components/dashboard/agent-model-picker';
import { SessionModeChip } from '@/components/dashboard/session-config-dropdown';
import { agentById, reconcileAgainst, type AgentCatalog, type SessionConfig } from '@/lib/agent-catalog';
import { startModes } from '@/lib/agent-modes';
import type { AgentProfile, MachineSummary, TeamSummary } from '@/lib/backend-api';
import { agentRun, machineAgents } from '@/lib/machine-agents';
import { configAfterPick, savedAgentConfig } from '../lib/run-config';

/**
 * While a saved agent is picked there is no mode to set: the run takes that
 * agent's settings as they are when it fires.
 */
export function AgentFields({
  config,
  onConfigChange,
  profiles,
  teams,
  profileId,
  onProfileChange,
  machine,
  baseCatalog,
  catalog,
  listsLoaded,
}: {
  config: SessionConfig;
  onConfigChange: (config: SessionConfig) => void;
  profiles: AgentProfile[];
  teams: TeamSummary[] | undefined;
  profileId: string | null;
  onProfileChange: (profile: AgentProfile | null) => void;
  machine: MachineSummary | null;
  baseCatalog: AgentCatalog;
  /** `baseCatalog` with the machine's own lists, once `listsLoaded`. */
  catalog: AgentCatalog;
  listsLoaded: boolean;
}) {
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  const [leftWith, setLeftWith] = useState<Record<string, SessionConfig>>({});
  const [agentBeforeSaved, setAgentBeforeSaved] = useState<string | null>(null);
  const saved = profiles.find((profile) => profile.id === profileId) ?? null;
  const reconcileOptions = useMemo(() => ({ keepUnlistedModel: !listsLoaded }), [listsLoaded]);
  const run = useMemo(
    () =>
      saved
        // A run gets the saved model even if this machine doesn't list it.
        ? reconcileAgainst(savedAgentConfig(saved), catalog, { keepUnlistedModel: true })
        : reconcileAgainst(config, catalog, reconcileOptions),
    [saved, config, catalog, reconcileOptions],
  );
  const { availability, entries, installed } = useMemo(
    () => machineAgents(baseCatalog, catalog, machine),
    [baseCatalog, catalog, machine],
  );
  const agents = useMemo(
    () => installed.map((entry) => agentRun(catalog, entry, leftWith[entry.id], listsLoaded)),
    [installed, catalog, leftWith, listsLoaded],
  );
  const current = agentRun(
    catalog,
    entries.find(({ id }) => id === run.agent) ?? { id: run.agent, label: run.agent },
    run,
    listsLoaded && !saved,
  );

  const pickRun = (pick: RunPick) => {
    const sameAgent = pick.agentId === run.agent;
    if (!saved && sameAgent && !pick.model && pick.effort === undefined) return;
    const previous = saved
      ? (leftWith[pick.agentId] ?? (sameAgent ? run : undefined))
      : sameAgent ? run : leftWith[pick.agentId];
    if (!saved) setLeftWith((prev) => ({ ...prev, [run.agent]: run }));
    if (profileId) onProfileChange(null);
    onConfigChange(configAfterPick(previous, pick, catalog, reconcileOptions));
  };

  const pickSaved = (profile: AgentProfile | null) => {
    if (!profile) {
      if (saved) pickRun({ agentId: agentBeforeSaved ?? run.agent });
      return;
    }
    if (!saved) {
      setLeftWith((prev) => ({ ...prev, [run.agent]: run }));
      setAgentBeforeSaved(run.agent);
    }
    onProfileChange(profile);
  };

  const agent = agentById(catalog, run.agent);
  const modes = saved ? [] : startModes(agent, run.model).map(({ id, label }) => ({ value: id, label }));
  const ownModes = !!agent?.modes?.length;
  const setMode = (field: 'permission_mode' | 'opencode_mode') => (mode: string) =>
    onConfigChange(reconcileAgainst({ ...run, [field]: mode }, catalog, reconcileOptions));

  return (
    <div ref={setRow} className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1.5">
      <AgentModelPicker
        side="bottom"
        endOf={row}
        current={current}
        agents={agents}
        onPick={pickRun}
        savedAgents={{ profiles, teams, selected: saved, machine, onPick: pickSaved, keepsOwnRun: true }}
        warning={availability.known && !availability.isInstalled(run.agent) ? 'Not installed on this machine' : null}
      />
      <SessionModeChip
        side="bottom"
        permissionModes={ownModes ? undefined : modes}
        currentPermissionMode={run.permission_mode}
        onPermissionModeChange={setMode('permission_mode')}
        opencodeModes={ownModes ? modes : undefined}
        currentOpencodeMode={run.opencode_mode}
        onOpencodeMode={setMode('opencode_mode')}
      />
    </div>
  );
}
