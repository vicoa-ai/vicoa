import type { CatalogAgent, CatalogEnumEntry, SessionConfig } from '@/lib/agent-catalog';
import type { RunSettings } from '@/lib/run-with';

/** How much an agent may do without being asked, by mode id. */
const FREEDOM: Record<string, number> = {
  plan: 0,
  readOnly: 0,
  default: 1,
  agent: 1,
  build: 1,
  acceptEdits: 2,
  autoEdit: 2,
  auto: 3,
  bypassPermissions: 4,
  yolo: 4,
};

/** `ask` answers questions only in Cursor, and works with approvals in Codex. */
function freedomOf(agentId: string, mode: string): number | undefined {
  if (mode === 'ask') return agentId === 'codex' ? 1 : 0;
  return FREEDOM[mode];
}

export function startModes(agent: CatalogAgent | undefined, modelId: string | undefined): CatalogEnumEntry[] {
  if (!agent) return [];
  if (agent.modes?.length) return agent.modes;
  const optIns = agent.models?.find((model) => model.id === modelId)?.permission_modes ?? [];
  return (agent.permission_modes ?? []).filter((mode) => !mode.opt_in || optIns.includes(mode.id));
}

export function takeoverModes(agent: CatalogAgent | undefined, modelId: string | undefined): CatalogEnumEntry[] {
  // With live modes, `opt_in` only marks what machines too old to switch
  // agents don't take.
  if (agent?.live_permission_modes && !agent.modes?.length) return agent.permission_modes ?? [];
  return startModes(agent, modelId);
}

/** For where the mode isn't asked: auto, or once reconciled the agent's own
 *  default where it has no such mode. Never what was picked for another run. */
export function onAutoMode(config: SessionConfig): SessionConfig {
  return { ...config, permission_mode: 'auto', opencode_mode: undefined };
}

/** The freest mode of `to` that allows no more than `from` did, else its strictest. */
export function modeAfterSwitch(
  from: RunSettings,
  to: CatalogAgent,
  modelId: string | undefined,
): string | undefined {
  const modes = takeoverModes(to, modelId);
  const allowed = (from.agent && from.mode ? freedomOf(from.agent, from.mode) : undefined) ?? 1;
  // Codex's own default is whatever its config.toml says, so nobody can tell
  // how much that allows.
  const hasOwnAsk = to.id === 'codex' && modes.some(({ id }) => id === 'ask');
  const known = modes
    .filter(({ id }) => !(hasOwnAsk && id === 'default'))
    .flatMap(({ id }) => {
      const freedom = freedomOf(to.id, id);
      return freedom === undefined ? [] : [{ id, freedom }];
    });
  if (known.length === 0) return (modes.find((mode) => mode.is_default) ?? modes[0])?.id;
  const within = known.filter(({ freedom }) => freedom <= allowed);
  const wanted = within.length > 0
    ? Math.max(...within.map(({ freedom }) => freedom))
    : Math.min(...known.map(({ freedom }) => freedom));
  const candidates = known.filter(({ freedom }) => freedom === wanted);
  return (candidates.find(({ id }) => id === from.mode) ?? candidates[0]).id;
}
