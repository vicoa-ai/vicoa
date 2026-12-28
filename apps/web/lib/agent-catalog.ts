/**
 * Per-agent catalog + session-config types backing the new-session pickers.
 *
 * Mirrors plans/new-session-model-selection.md §3.3, §4.1, §6.1 and the Dart
 * version at vicoa-app/lib/backend/agent_catalog.dart. The baked-in fallback
 * at the bottom is the source of truth when /api/v1/agent-catalog is
 * unreachable on cold start.
 */

import type { RemoteAgentType } from "@/lib/backend-api";

export interface CatalogEnumEntry {
  id: string;
  label: string;
  is_default?: boolean;
  /**
   * Marks the entry as model-specific. When `true`, it only renders if the
   * active model's per-model array names it; "common" entries (the default)
   * are always shown. Mirrors the additive shape in the backend catalog.
   */
  opt_in?: boolean;
  description?: string;
}

export interface CatalogModel {
  id: string;
  label: string;
  description?: string;
  is_default?: boolean;
  /** Per-model filter over the agent-level `thinking_efforts` (opt-in entries). */
  thinking_efforts?: string[];
  /** Override the agent-level `is_default` effort for this model. */
  default_thinking_effort?: string;
  /** Per-model filter over the agent-level `permission_modes` (Sonnet 4.6+ and Opus 4.7+ carry `auto`). */
  permission_modes?: string[];
  // What the machine's CLI reported about this model (backend
  // `protocol/agent_models.py`); absent on the static catalog's entries.
  /** The efforts this model takes, in the agent's order. `[]` = no effort setting. */
  efforts?: string[];
  /** The effort the agent itself starts this model on. */
  default_effort?: string;
  /** An older version, or one the agent hides (the daemon lists these after the rest of their kind). */
  more?: boolean;
  /** The agent hides it from its own picker (always `more` too; listed last). */
  hidden?: boolean;
  /** For ids that carry their effort (`gemini-3.8-flash-high`): the model without it. */
  family?: string;
  family_label?: string;
  /** The effort this id stands for, within its `family`. */
  effort?: string;
}

export interface CatalogAgent {
  id: string;
  label: string;
  /** The wrapper can deliver a queued message into the *running* turn (the
   *  queue bar's Steer button). Codex (`turn/steer`), Claude Code (streaming
   *  stdin, picked up at the next tool boundary) and pi/omp (`steer` RPC);
   *  absent for ACP agents and OpenCode, which only queue. */
  supports_steer?: boolean;
  models: CatalogModel[] | null;
  thinking_efforts?: CatalogEnumEntry[];
  reasoning_efforts?: CatalogEnumEntry[];
  permission_modes?: CatalogEnumEntry[];
  /** The modes differ per machine: what one reports replaces `permission_modes`
   *  (its `opt_in` entries are those an older daemon doesn't take). */
  live_permission_modes?: boolean;
  modes?: CatalogEnumEntry[];
}

/**
 * One ACP agent a machine can add with one click (backend
 * `protocol/acp_catalog.py`). `command` is the whole launch argv; it goes
 * into the machine's `~/.vicoa/config.json` verbatim.
 */
export interface AcpCatalogEntry {
  id: string;
  label: string;
  description: string;
  command: string[];
  env?: Record<string, string>;
  install_url: string;
  version?: string;
}

export interface AgentCatalog {
  version: string;
  min_cli_version: string;
  min_client_version: string;
  agents: CatalogAgent[];
  /**
   * Agents a machine can add from Settings → Providers. Not in `agents`: a
   * daemon only knows them once they are in its config, and they carry no
   * model/mode lists — an ACP agent reports those at session/new. Absent
   * from the baked-in fallback; the server fills it.
   */
  acp_catalog?: AcpCatalogEntry[];
}

export function agentById(catalog: AgentCatalog, id: string): CatalogAgent | undefined {
  return catalog.agents.find((a) => a.id === id);
}

/** A Codex permission profile the user defined, as a mode id (backend `protocol/codex_modes.py`). */
const PROFILE_MODE_PREFIX = 'profile:';

export function permissionModeLabel(agent: CatalogAgent | undefined, modeId: string): string {
  const listed = agent?.permission_modes?.find((e) => e.id === modeId);
  if (listed) return listed.label;
  return modeId.startsWith(PROFILE_MODE_PREFIX) ? modeId.slice(PROFILE_MODE_PREFIX.length) : modeId;
}

/** Picker label for an agent — every agent renders with its plain label. */
export function agentPickerLabel(_agentId: string, label: string): string {
  return label;
}

/**
 * A display label for an agent id the catalog has never heard of.
 *
 * User-defined providers (`agents.providers` in `~/.vicoa/config.json`) exist
 * only on the user's own machine, so the catalog shipped with this client
 * cannot describe them — that is the point of the feature. The daemon reports
 * them in `available_agents`; this makes a readable label out of the id, which
 * is all we have. `kimi-work` -> `Kimi Work`.
 */
export function customAgentLabel(agentId: string): string {
  return agentId
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Drop a trailing `(provider)` that an older daemon baked into a model label.
 *
 * Daemons up to and including the 1.7.x line labelled Pi/Oh My Pi models
 * `"Claude Haiku 4.5 (anthropic)"`. The provider now rides in the muted id
 * shown beside the name, so that suffix reads as a stutter — and it outlives
 * the daemon that produced it, because labels are cached per machine
 * (`machine_agent_models`) and pinned on running sessions' `session_config`.
 *
 * Deliberately narrow: only a trailing parenthetical whose content is exactly
 * the id's own provider segment. Pi genuinely ships
 * `"Claude Haiku 4.5 (latest)"` — a real distinction between the moving alias
 * and the dated build — and that must survive untouched.
 */
export function normalizeModelLabel(id: string, label: string): string {
  const provider = id.includes('/') ? id.slice(0, id.indexOf('/')) : '';
  if (!provider) return label;
  const suffix = ` (${provider})`;
  return label.endsWith(suffix) ? label.slice(0, -suffix.length) : label;
}

/**
 * One entry of the machine's `machine_agent_models` row: `{id, label}` plus
 * whatever its CLI told the daemon (the `CatalogModel` fields of the same
 * names). A daemon or session from before those facts sends only id + label.
 */
export interface CachedAgentEntry {
  id: string;
  label: string;
  efforts?: string[];
  default_effort?: string;
  is_default?: boolean;
  more?: boolean;
  hidden?: boolean;
  family?: string;
  family_label?: string;
  effort?: string;
}

/** The facts a cached entry adds to a model, type-checked (the row is JSON). */
function liveFacts(entry: CachedAgentEntry): Partial<CatalogModel> {
  const out: Partial<CatalogModel> = {};
  if (Array.isArray(entry.efforts)) {
    out.efforts = entry.efforts.filter((e): e is string => typeof e === 'string');
  }
  if (typeof entry.default_effort === 'string') out.default_effort = entry.default_effort;
  if (entry.more === true) out.more = true;
  if (entry.hidden === true) out.hidden = true;
  if (typeof entry.family === 'string') out.family = entry.family;
  if (typeof entry.family_label === 'string') out.family_label = entry.family_label;
  if (typeof entry.effort === 'string') out.effort = entry.effort;
  return out;
}

/** The "let the agent pick its own model" ids: never sent as a model. */
export function isDeferModelId(id: string | undefined): boolean {
  return id === 'default' || id === 'auto';
}

export function agentLabel(agentId: string, catalog: AgentCatalog = AGENT_CATALOG_FALLBACK): string {
  return agentById(catalog, agentId)?.label ?? customAgentLabel(agentId);
}

/** The model to ask an agent for, or undefined to leave it to the agent. */
export function modelToAskFor(agentId: string | undefined, model: string | undefined): string | undefined {
  const takesAnyId = agentId === 'claude' || agentId === 'codex';
  return !takesAnyId && isDeferModelId(model) ? undefined : model;
}

/**
 * What the machine's `machine_agent_models` cache knows besides the model
 * lists. `modes` is the agent's ACP session modes (only for agents whose
 * source reported them); `labels` is the daemon's `agent_labels` map, the
 * only display name a client can have for a provider that exists solely in
 * that machine's config.
 */
export interface CachedAgentExtras {
  modes?: Record<string, CachedAgentEntry[]>;
  labels?: Record<string, string>;
}

/** The "defer to the agent's own model" sentinel a synthesized entry gets. */
const SYNTHESIZED_DEFAULT_MODEL: CatalogModel = { id: 'default', label: 'Default', is_default: true };

/**
 * Return `base` with each agent's model list replaced by the machine's cached
 * real models when present (keyed by agent id). Agents without a cached entry
 * keep their static catalog defaults. Lets the new-session picker show a
 * machine's actual models once an ACP agent has run there once — or, since a
 * daemon `provider-probe` also fills the cache, once it has been Checked or
 * Added from Settings → Providers.
 *
 * Cached ids the static catalog has never heard of (a catalog agent such as
 * Qwen Code, or a provider hand-written into the machine's config) get a
 * synthesized entry appended, so the picker can render a real model / mode
 * dropdown for them instead of nothing at all. It carries the `default`
 * sentinel (never sent as a model — `toSpawnMetadata`'s rule) plus the cached
 * models, and the cached modes as `permission_modes` — the field the generic
 * ACP spawn path forwards as the initial session mode. No efforts: nothing
 * the cache knows maps to them.
 */
export function catalogWithCachedModels(
  base: AgentCatalog,
  cachedByAgent: Record<string, CachedAgentEntry[]>,
  extras: CachedAgentExtras = {},
): AgentCatalog {
  if (!cachedByAgent || Object.keys(cachedByAgent).length === 0) return base;
  const known = new Set(base.agents.map((a) => a.id));
  const synthesized: CatalogAgent[] = Object.keys(cachedByAgent)
    .filter((id) => !known.has(id) && (cachedByAgent[id]?.length ?? 0) > 0)
    .sort()
    .map((id) => {
      const cached = cachedByAgent[id].filter((m) => m.id !== SYNTHESIZED_DEFAULT_MODEL.id);
      const liveDefault = cached.some((m) => m.is_default === true);
      const models: CatalogModel[] = [
        // The agent named its own default: that one is the default, no sentinel.
        ...(liveDefault ? [] : [{ ...SYNTHESIZED_DEFAULT_MODEL }]),
        ...cached.map((m) => ({
          id: m.id,
          label: normalizeModelLabel(m.id, m.label || m.id),
          ...liveFacts(m),
          ...(m.is_default === true ? { is_default: true } : {}),
        })),
      ];
      const entry: CatalogAgent = {
        id,
        label: extras.labels?.[id] || customAgentLabel(id),
        models,
      };
      const modes = cachedModesAsPermissionModes(extras.modes?.[id]);
      if (modes) entry.permission_modes = modes;
      return entry;
    });
  return {
    ...base,
    agents: [...base.agents.map((a) => {
      const cached = cachedByAgent[a.id];
      // A static entry with no curated mode list (Copilot, Kimi, Hermes: "source
      // modes from the live session") takes the machine's cached ones, as does
      // one whose list is only for machines that report none (Codex). Cursor
      // and Gemini keep their verified catalog lists.
      const cachedModes = a.permission_modes?.length && !a.live_permission_modes
        ? undefined
        : cachedModesAsPermissionModes(extras.modes?.[a.id]);
      if (!cached || cached.length === 0) return cachedModes ? { ...a, permission_modes: cachedModes } : a;
      // The machine's entry wins on what its CLI reported (efforts, default,
      // grouping); the catalog entry fills in what only Vicoa knows about an id
      // it has heard of (`permission_modes`, a description). Genuinely custom
      // ids (a user's ANTHROPIC_MODEL slug, an ACP variant) keep the common
      // set only.
      const liveDefault = cached.some((m) => m.is_default === true);
      const catalogById = new Map((a.models ?? []).map((m) => [m.id, m] as const));
      const cachedModels: CatalogModel[] = cached.map((m) => {
        const known = catalogById.get(m.id);
        const label = normalizeModelLabel(m.id, m.label || m.id);
        const merged: CatalogModel = known
          ? { ...known, label: m.label ? label : known.label, ...liveFacts(m) }
          : { id: m.id, label, ...liveFacts(m) };
        // When the CLI named its default, it is the default: the catalog's own
        // pick (a model this account may not even have) steps aside.
        if (liveDefault) {
          if (m.is_default === true) merged.is_default = true;
          else delete merged.is_default;
        }
        return merged;
      });
      // Keep the agent's "defer to its own model" sentinel (`auto`/`default`)
      // at the top while the CLI names no default of its own: the cached list
      // is the machine's real models and never includes that synthetic id, so
      // without it a stored default would match no entry and the spawn would
      // lose the defer behaviour (toSpawnMetadata sends no model for it). Only
      // the sentinel ids: a concrete catalog default (Codex's) is a model like
      // any other and is listed only if the machine has it.
      const sentinel = liveDefault
        ? undefined
        : a.models?.find((m) => m.is_default && isDeferModelId(m.id));
      const models = sentinel && !cachedModels.some((m) => m.id === sentinel.id)
        ? [{ ...sentinel }, ...cachedModels]
        : cachedModels;
      return cachedModes ? { ...a, models, permission_modes: cachedModes } : { ...a, models };
    }), ...synthesized],
  };
}

/**
 * An ACP agent's cached session modes as a `permission_modes` enum. The
 * agent's first advertised mode is its own default (that is what `session/new`
 * starts in), so it carries `is_default`. `undefined` when nothing is cached.
 */
function cachedModesAsPermissionModes(modes: CachedAgentEntry[] | undefined): CatalogEnumEntry[] | undefined {
  if (!modes || modes.length === 0) return undefined;
  return modes.map((m, i) => ({
    id: m.id,
    label: m.label || m.id,
    ...(i === 0 ? { is_default: true } : {}),
  }));
}

/**
 * `catalog` for an automation. Nobody is there to approve, so on the default
 * mode Codex reviews its own requests (`CodexPermissions.resolve` in the
 * backend), and asking becomes a choice of its own. Unchanged for a machine
 * that lists `ask` already: its default is the user's config.toml.
 */
export function catalogForAutomations(catalog: AgentCatalog): AgentCatalog {
  return {
    ...catalog,
    agents: catalog.agents.map((agent) => {
      if (!agent.live_permission_modes) return agent;
      const modes = agent.permission_modes ?? [];
      const listed = (id: string) => modes.find((m) => m.id === id && !m.opt_in);
      const asks = listed('default');
      const reviews = listed('auto');
      if (!asks || !reviews || listed('ask')) return agent;
      return {
        ...agent,
        permission_modes: [
          { ...reviews, id: 'default', is_default: true },
          { id: 'ask', label: asks.label },
          ...modes.filter((m) => m !== asks && m !== reviews),
        ],
      };
    }),
  };
}

/**
 * The agent a running session's model picker offers: the models the session
 * reported, each with what the catalog knows about it, else the catalog's own
 * list. The catalog's "let the agent pick" sentinel means nothing mid-session,
 * so it is left out. When that list lacks `runningModelId` (an older daemon's
 * can), it is added from `machineModels`, the machine's cached list.
 */
export function runningSessionAgent(
  catalog: AgentCatalog,
  agentId: string,
  sessionModels: CachedAgentEntry[],
  runningModelId: string | null | undefined,
  machineModels: CachedAgentEntry[] | undefined,
): CatalogAgent | undefined {
  const base = agentById(catalog, agentId);
  const listedIds = sessionModels.length > 0 ? sessionModels.map((m) => m.id) : (base?.models ?? []).map((m) => m.id);
  const fromMachine = runningModelId && !listedIds.includes(runningModelId)
    ? machineModels?.find((m) => m.id === runningModelId)
    : undefined;
  const running = fromMachine ? { ...fromMachine, is_default: undefined } : undefined;
  if (sessionModels.length === 0) {
    if (!base || !running) return base;
    const row = agentById(catalogWithCachedModels(catalog, { [agentId]: [running] }), agentId)
      ?.models?.find((m) => m.id === running.id);
    return row ? { ...base, models: [...(base.models ?? []), row] } : base;
  }
  const entries = running ? [...sessionModels, running] : sessionModels;
  const merged = agentById(catalogWithCachedModels(catalog, { [agentId]: entries }), agentId);
  if (!merged) return undefined;
  const ids = new Set(entries.map((m) => m.id));
  return { ...merged, models: (merged.models ?? []).filter((m) => ids.has(m.id)) };
}

/**
 * Per-agent selected config. Persisted to localStorage per plan §3.5; built
 * into `metadata` on the spawn-session RPC per §3.6.
 */
export interface SessionConfig {
  agent: RemoteAgentType | string;
  model?: string;
  /** Every agent with an effort setting except Codex (see `effortField`). */
  thinking_effort?: string;
  /** codex */
  reasoning_effort?: string;
  /** claude / codex */
  permission_mode?: string;
  /** opencode `build|plan` */
  opencode_mode?: string;
}

// ---------------------------------------------------------------------------
// Efforts
// ---------------------------------------------------------------------------

/** Labels for effort ids no agent-level list names (a CLI adds them first). */
export const EFFORT_LABELS: Record<string, string> = {
  max: 'Max',
  ultra: 'Ultra',
  xhigh: 'Extra High',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  minimal: 'Minimal',
  none: 'None',
  off: 'Off',
};

/** Low to high, for ordering a model's efforts and finding the nearest one. */
const EFFORT_RANK = new Map<string, number>(
  ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'ultra', 'max'].map((id, i) => [id, i]),
);

/** Which `SessionConfig` field carries an agent's effort. */
export function effortField(agentId: string): 'thinking_effort' | 'reasoning_effort' {
  return agentId === 'codex' ? 'reasoning_effort' : 'thinking_effort';
}

function agentEffortList(agent: CatalogAgent): CatalogEnumEntry[] {
  return (effortField(agent.id) === 'reasoning_effort' ? agent.reasoning_efforts : agent.thinking_efforts) ?? [];
}

/** Display label for an effort id: the agent's own, else a generic one. */
export function effortLabel(id: string, agent?: CatalogAgent): string {
  const own = agent ? agentEffortList(agent).find((e) => e.id === id)?.label : undefined;
  if (own) return own;
  if (EFFORT_LABELS[id]) return EFFORT_LABELS[id];
  return id
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * A model's effort ids in the direction the agent's list reads (Claude top
 * down, Codex bottom up), so a new id lands where it belongs. Without an
 * agent-level list the CLI's own order stands.
 */
function orderEfforts(ids: string[], agentList: CatalogEnumEntry[]): string[] {
  const unique = Array.from(new Set(ids));
  const first = agentList.length > 1 ? EFFORT_RANK.get(agentList[0].id) : undefined;
  const last = agentList.length > 1 ? EFFORT_RANK.get(agentList[agentList.length - 1].id) : undefined;
  if (first === undefined || last === undefined) return unique;
  const sign = first > last ? -1 : 1;
  const ranked = unique
    .filter((id) => EFFORT_RANK.has(id))
    .sort((a, b) => sign * (EFFORT_RANK.get(a)! - EFFORT_RANK.get(b)!));
  return [...ranked, ...unique.filter((id) => !EFFORT_RANK.has(id))];
}

/**
 * The efforts to offer for `model`: the ones its CLI reported when the
 * machine said (an empty list means the model has none), else the catalog's
 * agent-level list with its per-model opt-ins.
 */
export function effortChoices(agent: CatalogAgent, model: CatalogModel | undefined): CatalogEnumEntry[] {
  const agentList = agentEffortList(agent);
  if (model?.efforts) {
    return orderEfforts(model.efforts, agentList).map((id) => ({ id, label: effortLabel(id, agent) }));
  }
  const optIns = new Set(model?.thinking_efforts ?? []);
  return agentList.filter((e) => !e.opt_in || optIns.has(e.id));
}

/** `target` if offered, else the offered effort closest to it (the lower on a tie). */
export function nearestEffort(target: string, ids: string[]): string | undefined {
  if (ids.length === 0) return undefined;
  if (ids.includes(target)) return target;
  const want = EFFORT_RANK.get(target);
  if (want === undefined) return ids[0];
  let best: string | undefined;
  let bestRank = 0;
  let bestDistance = Infinity;
  for (const id of ids) {
    const rank = EFFORT_RANK.get(id);
    if (rank === undefined) continue;
    const distance = Math.abs(rank - want);
    if (distance < bestDistance || (distance === bestDistance && rank < bestRank)) {
      best = id;
      bestRank = rank;
      bestDistance = distance;
    }
  }
  return best ?? ids[0];
}

/**
 * The effort a new session of `model` starts on: what the agent itself
 * starts the model on (Codex reports it), else the catalog's choice for the
 * agent, moved to the nearest effort the model takes. `undefined` for an
 * agent with no catalog list (OpenCode, the ACP agents): their own default
 * stands and no effort is sent.
 */
export function defaultEffortFor(agent: CatalogAgent, model: CatalogModel | undefined): string | undefined {
  const agentList = agentEffortList(agent);
  if (agentList.length === 0) return undefined;
  const choices = effortChoices(agent, model).map((e) => e.id);
  const wanted =
    model?.default_effort ??
    model?.default_thinking_effort ??
    (agentList.find((e) => e.is_default) ?? agentList[0]).id;
  return nearestEffort(wanted, choices);
}

/**
 * For an agent whose model ids carry their effort (Antigravity's
 * `gemini-3.8-flash-high`): the efforts of `modelId`'s family, each with the
 * id that picks it. Empty when the model has no family or only one effort.
 */
export function familyEffortChoices(
  agent: CatalogAgent,
  modelId: string | undefined,
): { id: string; label: string; modelId: string }[] {
  const models = agent.models ?? [];
  const current = models.find((m) => m.id === modelId);
  if (!current?.family) return [];
  const members = models.filter((m) => m.family === current.family && m.effort);
  if (members.length < 2) return [];
  return members
    .slice()
    .sort((a, b) => (EFFORT_RANK.get(b.effort!) ?? -1) - (EFFORT_RANK.get(a.effort!) ?? -1))
    .map((m) => ({ id: m.effort!, label: effortLabel(m.effort!, agent), modelId: m.id }));
}

/** One row of a model picker. */
export interface PickerModel {
  id: string;
  label: string;
}

/**
 * The rows a model picker shows: one per model, except that a family of ids
 * differing only in their effort is one row (labelled without the effort,
 * which gets its own picker). A family row stands for the selected member when
 * it holds it, else the member at the current effort, the agent's default or
 * the first. Rows keep the list's order.
 */
export function pickerModels(agent: CatalogAgent | undefined, currentModelId: string | undefined): PickerModel[] {
  const models = agent?.models ?? [];
  const currentEffort = models.find((m) => m.id === currentModelId)?.effort;
  const out: PickerModel[] = [];
  const seenFamilies = new Set<string>();
  for (const m of models) {
    if (!m.family) {
      out.push({ id: m.id, label: m.label });
      continue;
    }
    if (seenFamilies.has(m.family)) continue;
    seenFamilies.add(m.family);
    const members = models.filter((x) => x.family === m.family);
    const pick =
      members.find((x) => x.id === currentModelId) ??
      members.find((x) => currentEffort !== undefined && x.effort === currentEffort) ??
      members.find((x) => x.is_default) ??
      members[0];
    out.push({ id: pick.id, label: m.family_label ?? m.family });
  }
  return out;
}

export interface PickerEffort {
  id: string;
  label: string;
  /** Picking it means switching to this model id (see `familyEffortChoices`). */
  modelId?: string;
}

/** An agent as a picker offers it, with what it would run on if picked. */
export interface PickerAgent {
  id: string;
  label: string;
  models: PickerModel[];
  model: string | null;
  efforts: PickerEffort[];
  effort: string | null;
}

/** An effort without a rank goes last. */
function mostEffortFirst<Effort extends { id: string }>(efforts: Effort[]): Effort[] {
  const rank = (effort: Effort) => EFFORT_RANK.get(effort.id) ?? -1;
  return [...efforts].sort((a, b) => rank(b) - rank(a));
}

export function pickerAgent(
  agent: CatalogAgent,
  running: { model?: string | null; effort?: string | null },
  options: {
    label?: string;
    /** Offer to leave the effort to an agent that has no list of its own. */
    offerDefaultEffort?: boolean;
  } = {},
): PickerAgent {
  const model = running.model ?? null;
  const common = { id: agent.id, label: options.label ?? agent.label, models: pickerModels(agent, model ?? undefined), model };
  const family = familyEffortChoices(agent, model ?? undefined);
  if (family.length > 0) {
    return { ...common, efforts: family, effort: family.find((e) => e.modelId === model)?.id ?? null };
  }
  const choices = mostEffortFirst(
    effortChoices(agent, agent.models?.find((m) => m.id === model)).map(({ id, label }) => ({ id, label })),
  );
  const agentDecides = options.offerDefaultEffort === true && choices.length > 0 && agentEffortList(agent).length === 0;
  return {
    ...common,
    efforts: agentDecides ? [{ id: '', label: 'Default' }, ...choices] : choices,
    effort: running.effort ?? (agentDecides ? '' : null),
  };
}

export function effortAfterSwitch(
  agent: CatalogAgent,
  modelId: string,
  effort: string | null | undefined,
): string | undefined {
  if (!effort) return undefined;
  return nearestEffort(effort, effortChoices(agent, agent.models?.find((m) => m.id === modelId)).map((e) => e.id));
}

/** `effort` is set where the model id carries it. */
export function modelName(agent: CatalogAgent | undefined, modelId: string): { model: string; effort?: string } {
  // A session lists what it can switch to now, which may leave out what it ran on.
  const known = [...(agent?.models ?? []), ...(agentById(AGENT_CATALOG_FALLBACK, agent?.id ?? '')?.models ?? [])];
  const entry = known.find((m) => m.id === modelId);
  if (!entry) return { model: modelId };
  if (!entry.family || !entry.effort) return { model: entry.label };
  return { model: entry.family_label ?? entry.family, effort: effortLabel(entry.effort, agent) };
}

// ---------------------------------------------------------------------------
// Defaults and reconciling a stored config
// ---------------------------------------------------------------------------

function defaultModelOf(agent: CatalogAgent): CatalogModel | undefined {
  return agent.models?.find((m) => m.is_default) ?? agent.models?.[0];
}

/** Default config for a given agent, sourced from `is_default` in the catalog. */
export function defaultsFor(catalog: AgentCatalog, agentId: string): SessionConfig {
  if (!agentById(catalog, agentId)) return { agent: agentId };
  return reconcileAgainst({ agent: agentId }, catalog);
}

export interface ReconcileOptions {
  /**
   * Keep a model the list doesn't name, with the efforts stored for it, and a
   * permission mode of an agent whose modes the machine reports. For a list
   * that hasn't loaded yet: the remembered choice may well be on it.
   */
  keepUnlistedModel?: boolean;
}

/**
 * Reconcile a stored config against the live catalog. Stale values fall back
 * to catalog defaults (plan §3.5 step 3); never mutates input. The result is
 * what a picker shows and a spawn sends; callers keep storing what the user
 * picked, so a list that changes back brings the choice back with it.
 */
export function reconcileAgainst(
  config: SessionConfig,
  catalog: AgentCatalog,
  opts: ReconcileOptions = {},
): SessionConfig {
  const agent = agentById(catalog, config.agent);
  if (!agent) return opts.keepUnlistedModel ? { ...config } : { agent: config.agent };

  const inEnum = (entries: CatalogEnumEntry[] | undefined, v: string | undefined) =>
    v != null && (entries ?? []).some((e) => e.id === v);
  const defaultEnum = (entries: CatalogEnumEntry[] | undefined) => {
    if (!entries || entries.length === 0) return undefined;
    return entries.find((e) => e.is_default)?.id ?? entries[0].id;
  };

  let nextModel: string | undefined = config.model;
  let modelDef: CatalogModel | undefined;
  if (agent.models && agent.models.length > 0) {
    modelDef = agent.models.find((m) => m.id === nextModel);
    if (!modelDef && !(opts.keepUnlistedModel && nextModel)) {
      modelDef = defaultModelOf(agent);
      nextModel = modelDef?.id;
    }
  } else {
    nextModel = undefined;
  }

  // Effort: the stored one while the model takes it, else the model's default.
  // An unlisted model kept as is keeps its effort too.
  const field = effortField(agent.id);
  const storedEffort = config[field];
  const choices = effortChoices(agent, modelDef);
  let effort: string | undefined;
  if (opts.keepUnlistedModel && !modelDef && storedEffort) effort = storedEffort;
  else if (storedEffort && choices.some((e) => e.id === storedEffort)) effort = storedEffort;
  else effort = defaultEffortFor(agent, modelDef);

  // Common + per-model opt-ins: every entry without `opt_in` is shown;
  // opt_in entries only when the model names them.
  const pickWithModelFilter = (
    entries: CatalogEnumEntry[] | undefined,
    optIns: string[] | undefined,
    current: string | undefined,
  ): string | undefined => {
    if (!entries || entries.length === 0) return undefined;
    const optInSet = new Set(optIns ?? []);
    const filtered = entries.filter((e) => !e.opt_in || optInSet.has(e.id));
    if (filtered.length === 0) return defaultEnum(entries);
    if (current && filtered.some((e) => e.id === current)) return current;
    return (filtered.find((e) => e.is_default) ?? filtered[0]).id;
  };

  return {
    agent: config.agent,
    model: nextModel,
    thinking_effort: field === 'thinking_effort' ? effort : undefined,
    reasoning_effort: field === 'reasoning_effort' ? effort : undefined,
    permission_mode:
      opts.keepUnlistedModel && agent.live_permission_modes && config.permission_mode
        ? config.permission_mode
        : pickWithModelFilter(agent.permission_modes, modelDef?.permission_modes, config.permission_mode),
    opencode_mode: !agent.modes?.length
      ? undefined
      : inEnum(agent.modes, config.opencode_mode)
        ? config.opencode_mode
        : defaultEnum(agent.modes),
  };
}

/**
 * Build the daemon-bound `metadata` payload (plan §3.6). Dual-writes
 * `enable_thinking` for old daemons when `thinking_effort` is set.
 */
export function toSpawnMetadata(config: SessionConfig, prompt?: string): Record<string, unknown> {
  const m: Record<string, unknown> = {};
  if (prompt != null) m.prompt = prompt;
  if (config.agent === "claude") {
    if (config.model) m.model = config.model;
    if (config.thinking_effort) {
      m.thinking_effort = config.thinking_effort;
      // Dual-write for old daemons (plan §3.6). Old daemons ignore
      // thinking_effort entirely and only see `enable_thinking`.
      m.enable_thinking = config.thinking_effort !== "off";
    }
    if (config.permission_mode) m.permission_mode = config.permission_mode;
  } else if (config.agent === "codex") {
    if (config.model) m.model = config.model;
    if (config.reasoning_effort) m.reasoning_effort = config.reasoning_effort;
    if (config.permission_mode) m.permission_mode = config.permission_mode;
  } else if (config.agent === "omp" || config.agent === "pi") {
    // Pi family: model + thinking effort + (omp only) permission mode. Unlike
    // Claude there is no legacy `enable_thinking` to dual-write.
    // `default`/`auto` means "keep the agent's own configured model".
    if (config.model && config.model !== "default" && config.model !== "auto") {
      m.model = config.model;
    }
    if (config.thinking_effort) m.thinking_effort = config.thinking_effort;
    if (config.permission_mode) m.permission_mode = config.permission_mode;
  } else if (config.agent === "opencode") {
    if (config.opencode_mode) m.agent_mode = config.opencode_mode;
    // `default`/`auto` = keep OpenCode's own configured model (don't force
    // one); anything else is an explicit provider/model the user picked.
    if (config.model && config.model !== "default" && config.model !== "auto") {
      m.model = config.model;
    }
    // A model variant; unset keeps the model's own.
    if (config.thinking_effort) m.thinking_effort = config.thinking_effort;
  } else {
    // Generic ACP agents (cursor/gemini/copilot/kimi/hermes and any
    // catalog-added or synthesized one) and Antigravity: model, effort and
    // permission_mode pass through;
    // the wrapper applies them best-effort against the agent's live ACP
    // session state. `default`/`auto` is the "keep the agent's own model"
    // sentinel and is not sent (the wrapper would skip it anyway).
    if (config.model && config.model !== "default" && config.model !== "auto") {
      m.model = config.model;
    }
    if (config.permission_mode) m.permission_mode = config.permission_mode;
    // The agent's thought_level option, where it has one; Antigravity's
    // effort is part of the model id and never set here.
    if (config.thinking_effort) m.thinking_effort = config.thinking_effort;
  }
  return m;
}

/**
 * Two-row breakdown for the card summary. Row 1 = identity (agent + model);
 * Row 2 = configuration knobs (permission + effort/mode). Keep in sync with
 * the Dart `sessionConfigSummaryRows`.
 */
export function sessionConfigSummaryRows(catalog: AgentCatalog, config: SessionConfig): string[][] {
  const agent = agentById(catalog, config.agent);
  const row1: string[] = [agent?.label ?? config.agent];
  if (config.model && agent?.models) {
    const m = agent.models.find((m) => m.id === config.model);
    row1.push(m?.label ?? config.model);
  }

  const row2: string[] = [];
  if (config.permission_mode && agent?.permission_modes?.length) {
    row2.push(permissionModeLabel(agent, config.permission_mode));
  }
  const effort = config[effortField(config.agent)];
  if (effort) {
    const prefix = config.agent === "codex" ? "Reasoning" : config.agent === "claude" ? "Thinking" : "Effort";
    row2.push(`${prefix} - ${effortLabel(effort, agent)}`);
  }
  if (config.agent === "opencode" && config.opencode_mode && agent?.modes?.length) {
    const m = agent.modes.find((e) => e.id === config.opencode_mode);
    row2.push(m?.label ?? config.opencode_mode);
  }

  return row2.length > 0 ? [row1, row2] : [row1];
}

// ---------------------------------------------------------------------------
// Persistence (per-agent memory, plan §3.5)
// ---------------------------------------------------------------------------

const PERSIST_KEY_V2 = "vicoa:last-remote-session-selection-v2";
const PERSIST_KEY_V1 = "vicoa:last-remote-session-selection";

export type PersistedWorktree =
  | { mode: 'new' }
  | {
      mode: 'existing';
      path: string | null;
      branch: string | null;
      machineId?: string;
      directory?: string;
    };

export interface PersistedSelection {
  lastMachineId?: string;
  lastAgent?: string;
  perAgent: Record<string, SessionConfig>;
  /** Working directory last used with `lastMachineId`; restored only when that
   * machine is re-selected, else the machine's own default stands. */
  lastDirectory?: string;
  lastWorktree?: PersistedWorktree;
  /** Task chip last selected (web only); restored on mount, cleared on submit. */
  lastTaskId?: string;
}

export function loadPersistedSelection(): PersistedSelection {
  if (typeof window === "undefined") return { perAgent: {} };
  try {
    const rawV2 = window.localStorage.getItem(PERSIST_KEY_V2);
    if (rawV2) {
      const parsed = JSON.parse(rawV2) as Partial<PersistedSelection>;
      return {
        lastMachineId: parsed.lastMachineId,
        lastAgent: parsed.lastAgent,
        perAgent: parsed.perAgent ?? {},
        lastDirectory: parsed.lastDirectory,
        lastWorktree: parsed.lastWorktree,
        lastTaskId: parsed.lastTaskId,
      };
    }
    // Silent v1 → v2 migration (plan §3.5). v1 stored {machineId, agent}.
    const rawV1 = window.localStorage.getItem(PERSIST_KEY_V1);
    if (rawV1) {
      const v1 = JSON.parse(rawV1) as { machineId?: string; agent?: string };
      const migrated: PersistedSelection = {
        lastMachineId: v1.machineId,
        lastAgent: v1.agent,
        perAgent: {},
      };
      window.localStorage.setItem(PERSIST_KEY_V2, JSON.stringify(migrated));
      window.localStorage.removeItem(PERSIST_KEY_V1);
      return migrated;
    }
  } catch {
    /* swallow — fall through to defaults */
  }
  return { perAgent: {} };
}

/** Merge `payload` into the stored selection rather than overwriting it, so a
 * partial write (e.g. just `lastDirectory`) never drops sibling fields written
 * elsewhere (agent/config vs. machine/directory/worktree/task live on the same
 * blob but are saved from different call sites). Passing a field as `undefined`
 * clears it — `JSON.stringify` drops the key so it reads back absent. */
export function savePersistedSelection(payload: Partial<PersistedSelection>): void {
  if (typeof window === "undefined") return;
  try {
    const merged = { ...loadPersistedSelection(), ...payload };
    window.localStorage.setItem(PERSIST_KEY_V2, JSON.stringify(merged));
  } catch {
    /* ignore quota errors */
  }
}

// ---------------------------------------------------------------------------
// Baked-in fallback — keep in sync with `vicoa-backend/src/shared/agent_catalog.py`.
// Refresh process and upstream slug discovery: docs/agents/agent-catalog.md.
//
// **Never delete a model entry, even after upstream retires it.** Spawn-time
// `session_config` rows persisted on `agent_instances` reference model ids
// forever (plan plans/session-config-storage.md §3.5). Display surfaces
// resolve model labels through this catalog — deleting an entry degrades
// old-session display to a raw id like `claude-opus-4-7`. When a model is
// retired, add `deprecated: true` (future field) so the new-session picker
// hides it while the header label resolution keeps working. No model needs
// the flag today; this comment is the rule.
// ---------------------------------------------------------------------------

export const AGENT_CATALOG_FALLBACK: AgentCatalog = {
  version: "2026-12-11-1",
  min_cli_version: "1.20.0",
  min_client_version: "0.42.0",
  agents: [
    {
      id: "claude",
      label: "Claude Code",
      supports_steer: true,
      models: [
        // The fallback for a machine that hasn't reported Claude's own list
        // (with each model's efforts); every model starts on the agent-level
        // `high`, moved to the nearest effort it takes.
        // Only Opus 4.6 and Sonnet 4.6 carry a `[1m]` variant (Claude Code runs their bare id at
        // 200k); every other model here except Haiku 4.5 is natively 1M-context in Claude Code.
        // Fable 5 is premium-priced and thinking-always-on — offered but not the picker default.
        { id: "claude-fable-5-2", label: "Fable 5.2" },
        { id: "claude-fable-5", label: "Fable 5" },
        { id: "claude-opus-5-5", label: "Opus 5.5" },
        { id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
        { id: "claude-haiku-5-5", label: "Haiku 5.5" },
        { id: "claude-opus-5", label: "Opus 5" },
        { id: "claude-opus-4-8", label: "Opus 4.8" },
        { id: "claude-opus-4-7", label: "Opus 4.7" },
        { id: "claude-opus-4-6", label: "Opus 4.6" },
        { id: "claude-opus-4-6[1m]", label: "Opus 4.6 1M" },
        { id: "claude-sonnet-5", label: "Sonnet 5", is_default: true },
        { id: "claude-sonnet-4-6", label: "Sonnet 4.6" },
        { id: "claude-sonnet-4-6[1m]", label: "Sonnet 4.6 1M" },
        { id: "claude-haiku-4-5", label: "Haiku 4.5" },
      ],
      thinking_efforts: [
        { id: "max", label: "Max" },
        { id: "xhigh", label: "Extra High" },
        { id: "high", label: "High", is_default: true },
        { id: "medium", label: "Medium" },
        { id: "low", label: "Low" },
        { id: "off", label: "Off" },
      ],
      // `auto` is the default for every model, mirroring Claude Code. It is
      // deliberately not `opt_in`, so a model this fallback predates still gets
      // it (see the canonical catalog in backend/src/protocol/agent_catalog.py).
      permission_modes: [
        { id: "default", label: "Default" },
        { id: "auto", label: "Auto mode", is_default: true },
        { id: "acceptEdits", label: "Accept Edits" },
        { id: "plan", label: "Plan" },
        { id: "bypassPermissions", label: "Skip permissions (Yolo)" },
      ],
    },
    {
      id: "codex",
      label: "Codex",
      supports_steer: true,
      // The fallback for a machine that hasn't reported Codex's own list; a
      // machine's list (and its default) replaces these. Do NOT source from
      // ~/.codex/models_cache.json — that file is per-user / per-account
      // and reflects entitlements rather than the canonical slug list.
      // gpt-6.x in codex's own list order; minimum codex CLI per model in the canonical catalog.
      models: [
        { id: "gpt-5.5", label: "GPT-5.5", is_default: true },
        { id: "gpt-6.2-sol", label: "GPT-6.2-Sol" },
        { id: "gpt-6.2-astra", label: "GPT-6.2-Astra" },
        { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
        { id: "gpt-6-luna", label: "GPT-6-Luna" },
        { id: "gpt-5.6-sol", label: "GPT-5.6-Sol" },
        { id: "gpt-5.6-terra", label: "GPT-5.6-Terra" },
        { id: "gpt-5.6-luna", label: "GPT-5.6-Luna" },
      ],
      reasoning_efforts: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium", is_default: true },
        { id: "high", label: "High" },
        { id: "xhigh", label: "Extra High" },
      ],
      // What each mode sets: backend integrations/headless/codex/permission_modes.py.
      live_permission_modes: true,
      permission_modes: [
        { id: "default", label: "Default", is_default: true },
        { id: "ask", label: "Ask for approval", opt_in: true },
        { id: "auto", label: "Approve for me", opt_in: true },
        { id: "bypassPermissions", label: "Full Access" },
        { id: "readOnly", label: "Read Only", opt_in: true },
      ],
    },
    {
      id: "opencode",
      label: "OpenCode",
      // `default` keeps the user's own configured model (no --model at spawn);
      // the rest is a starter set. The real per-config list is reported live to
      // the mid-session gear (the wrapper PATCHes available_models).
      models: [
        { id: "default", label: "Default", is_default: true },
        { id: "opencode/big-pickle", label: "OpenCode Zen - big-pickle" },
      ],
      modes: [
        { id: "build", label: "Build", is_default: true },
        { id: "plan", label: "Plan" },
      ],
    },
    // Generic ACP agents (vicoa-backend integrations/headless/generic_acp.py).
    // `models` is a STATIC default set shown in the new-session picker —
    // account/version-specific upstream, so not exhaustive (an install's
    // other models appear in the mid-session gear, sourced live from
    // session/new). `auto`/`default` lets the user defer to the agent's own
    // choice. Modes ARE applied at spawn via set_mode. Verified June 2026:
    // cursor = agent/plan/ask; gemini = default/autoEdit(camelCase)/plan/yolo;
    // kimi = `default` only; copilot ACP mode ids undocumented.
    // Pi family (integrations/headless/pi_family/) — native RPC, not ACP.
    // Both proxy many providers whose real model list is per-machine config,
    // so like OpenCode `default` is the only static entry and the true list
    // arrives live in the mid-session gear. The CLIs also accept `minimal`
    // (both) and `auto` (omp) thinking levels; they are deliberately omitted
    // so the shared effort enum isn't widened for every agent.
    {
      id: "omp",
      label: "Oh My Pi",
      supports_steer: true,
      models: [{ id: "default", label: "Default", is_default: true }],
      thinking_efforts: [
        { id: "max", label: "Max" },
        { id: "xhigh", label: "Extra High" },
        { id: "high", label: "High" },
        { id: "medium", label: "Medium", is_default: true },
        { id: "low", label: "Low" },
        { id: "off", label: "Off" },
      ],
      // -> omp's `--approval-mode`. Reusing Vicoa's existing slugs keeps the
      // shared mode picker unchanged; the backend spec table owns the
      // translation. `default` means always-ask here.
      permission_modes: [
        { id: "default", label: "Always Ask", is_default: true },
        { id: "acceptEdits", label: "Write Approval" },
        { id: "bypassPermissions", label: "Skip permissions (Yolo)" },
      ],
    },
    {
      id: "pi",
      label: "Pi",
      supports_steer: true,
      models: [{ id: "default", label: "Default", is_default: true }],
      thinking_efforts: [
        { id: "max", label: "Max" },
        { id: "xhigh", label: "Extra High" },
        { id: "high", label: "High" },
        { id: "medium", label: "Medium", is_default: true },
        { id: "low", label: "Low" },
        { id: "off", label: "Off" },
      ],
      // Pi has no approval-mode flag at all, so no mode picker.
    },
    // Antigravity CLI (integrations/headless/antigravity/) — Google's `agy`,
    // driven over its stream-json stdio; neither ACP nor an SDK. Models are the
    // 2026-09-16 `agy models` list; every id already encodes its effort and
    // `--effort` hard-fails on a mismatch, so there is no thinking picker. The
    // wrapper PATCHes the live list into available_models at session start.
    // Headless agy cannot prompt: `default` auto-denies writes and commands,
    // `acceptEdits` allows workspace writes, `bypassPermissions` allows all.
    // No `supports_steer` — the CLI must not be written to mid-turn.
    {
      id: "antigravity",
      label: "Antigravity",
      models: [
        { id: "default", label: "Default", is_default: true },
        { id: "gemini-3.8-flash-high", label: "Gemini 3.8 Flash (High)" },
        { id: "gemini-3.8-flash-medium", label: "Gemini 3.8 Flash (Medium)" },
        { id: "gemini-3.8-flash-low", label: "Gemini 3.8 Flash (Low)" },
        { id: "gemini-3.7-flash-high", label: "Gemini 3.7 Flash (High)" },
        { id: "gemini-3.7-flash-medium", label: "Gemini 3.7 Flash (Medium)" },
        { id: "gemini-3.7-flash-low", label: "Gemini 3.7 Flash (Low)" },
        { id: "gemini-3.6-flash-high", label: "Gemini 3.6 Flash (High)" },
        { id: "gemini-3.6-flash-medium", label: "Gemini 3.6 Flash (Medium)" },
        { id: "gemini-3.6-flash-low", label: "Gemini 3.6 Flash (Low)" },
        { id: "gemini-3.1-pro-high", label: "Gemini 3.1 Pro (High)" },
        { id: "gemini-3.1-pro-low", label: "Gemini 3.1 Pro (Low)" },
        { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6 (Thinking)" },
        { id: "claude-opus-4-6-thinking", label: "Claude Opus 4.6 (Thinking)" },
        { id: "gpt-oss-120b-medium", label: "GPT-OSS 120B (Medium)" },
      ],
      permission_modes: [
        { id: "default", label: "Read only (auto-deny writes & commands)", is_default: true },
        { id: "acceptEdits", label: "Write approval (auto-deny commands)" },
        { id: "plan", label: "Plan" },
        { id: "bypassPermissions", label: "Skip permissions (Yolo)" },
      ],
    },
    {
      id: "cursor",
      label: "Cursor",
      models: [{ id: "auto", label: "Default", is_default: true },
        { id: "composer-2.5", label: "Composer 2.5" },
      ],
      permission_modes: [
        { id: "agent", label: "Agent", is_default: true },
        { id: "plan", label: "Plan" },
        { id: "ask", label: "Ask" },
      ],
    },
    {
      id: "gemini",
      label: "Gemini",
      models: [
        { id: "auto", label: "Default", is_default: true },
        { id: "gemini-3.1-flash-lite", label: "Gemini 3.1 Flash Lite" },
        { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
        { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
      ],
      permission_modes: [
        { id: "default", label: "Default", is_default: true },
        // Wire id is camelCase `autoEdit`, not the `auto_edit` flag spelling.
        { id: "autoEdit", label: "Auto Edit" },
        { id: "plan", label: "Plan" },
        { id: "yolo", label: "Skip permissions (Yolo)" },
      ],
    },
    {
      id: "copilot",
      label: "Copilot",
      // Copilot's default install offers these; richer model access is
      // subscription-gated. A starter set — an install's real options show in
      // the live gear, and the catalog id is resolved against live values at spawn.
      models: [
        { id: "default", label: "Default", is_default: true },
        { id: "gpt-5-mini", label: "GPT-5 mini" },
        { id: "claude-haiku-4.5", label: "Claude Haiku 4.5" },
      ],
      // ACP mode ids undocumented (Copilot CLI is closed source) — source
      // modes from the live session rather than guessing.
    },
    {
      id: "kimi",
      label: "Kimi",
      // `auto` skips --model (Kimi uses its config default_model); the rest
      // are common namespaced aliases. An install's real aliases show live.
      models: [
        { id: "auto", label: "Default", is_default: true },
        { id: "moonshot-ai/kimi-k2.5", label: "Kimi K2.5" },
        { id: "moonshot-ai/kimi-k2.6", label: "Kimi K2.6" },
        { id: "moonshot-ai/kimi-k2.7-code", label: "Kimi K2.7 Code" },
      ],
      // Kimi advertises only a single `default` ACP mode — no mode picker.
    },
    {
      id: "hermes",
      label: "Hermes",
      models: [{ id: "default", label: "Provider default", is_default: true }],
    },
  ],
};

export function agentCatalogFallback(): AgentCatalog {
  return AGENT_CATALOG_FALLBACK;
}
