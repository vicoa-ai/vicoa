import {
  agentById,
  defaultEffortFor,
  effortAfterSwitch,
  effortField,
  reconcileAgainst,
  type AgentCatalog,
  type CatalogAgent,
  type SessionConfig,
} from '@/lib/agent-catalog';
import { modeAfterSwitch, takeoverModes } from '@/lib/agent-modes';
import type { LeftAgent, RunSettings } from '@/lib/run-with';

/** What it ran with here before, else what a new session would start it on. */
export function settingsForAgent(
  agentId: string,
  {
    catalog,
    listsSettled,
    left,
    lastUsed,
    switchingFrom,
  }: {
    catalog: AgentCatalog;
    listsSettled: boolean;
    left: LeftAgent | undefined;
    lastUsed: SessionConfig | undefined;
    switchingFrom: RunSettings;
  },
): RunSettings {
  const config = left
    ? { agent: agentId, model: left.settings.model, [effortField(agentId)]: left.settings.effort }
    : (lastUsed ?? { agent: agentId });
  const run = reconcileAgainst(config, catalog, { keepUnlistedModel: !listsSettled });
  const agent = agentById(catalog, agentId);
  const ownMode = left?.modeAfter === switchingFrom.mode ? left?.settings.mode : undefined;
  return {
    agent: agentId,
    model: run.model,
    effort: run[effortField(agentId)],
    mode: ownMode ?? (agent && modeAfterSwitch(switchingFrom, agent, run.model)),
  };
}

export function pickForRunningAgent(
  settings: RunSettings,
  picked: RunSettings,
  agent: CatalogAgent | undefined,
): RunSettings {
  const model = picked.model ?? settings.model;
  const effort = picked.effort ?? settings.effort;
  const isPick = !!picked.model || !!picked.effort;
  return { ...settings, model, effort: agent && model && isPick ? effortAfterSwitch(agent, model, effort) : effort };
}

export function pickForOtherAgent(
  settings: RunSettings,
  pick: { model?: string; effort?: string },
  agent: CatalogAgent | undefined,
): RunSettings {
  const next = { ...settings, ...pick };
  if (!agent || !next.model) return next;
  const model = agent.models?.find(({ id }) => id === next.model);
  const modes = takeoverModes(agent, next.model);
  return {
    ...next,
    effort: effortAfterSwitch(agent, next.model, next.effort) ?? defaultEffortFor(agent, model),
    mode: modes.some(({ id }) => id === next.mode) ? next.mode : modeAfterSwitch(next, agent, next.model),
  };
}

export function modeField(agent: CatalogAgent | undefined): 'opencode_mode' | 'permission_mode' {
  return agent?.modes?.length ? 'opencode_mode' : 'permission_mode';
}

/** `config` with the mode a session on `from` would keep when it moved there. */
export function withModeOf(config: SessionConfig, from: SessionConfig, catalog: AgentCatalog): SessionConfig {
  const agent = agentById(catalog, config.agent);
  if (!agent) return config;
  const mode = from[modeField(agentById(catalog, from.agent))];
  const { model } = reconcileAgainst(config, catalog);
  return { ...config, [modeField(agent)]: modeAfterSwitch({ agent: from.agent, mode }, agent, model) };
}

/** `config` after a pick in the agent and model picker. Another agent runs as it
 *  was last used, and no freer than `config` does. */
export function configAfterPick(
  config: SessionConfig,
  { agentId, model, effort }: { agentId: string; model?: string; effort?: string },
  { catalog, lastUsed }: { catalog: AgentCatalog; lastUsed: Record<string, SessionConfig> },
): SessionConfig {
  const pick: Partial<SessionConfig> = {
    ...(model ? { model } : {}),
    ...(effort !== undefined ? { [effortField(agentId)]: effort || undefined } : {}),
  };
  if (agentId === config.agent) return { ...config, ...pick };
  return withModeOf({ ...lastUsed[agentId], agent: agentId, ...pick }, config, catalog);
}
