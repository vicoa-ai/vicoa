import { normalizeModelLabel, type CachedAgentEntry } from '@/lib/agent-catalog';
import { buildControlMessage } from '@/lib/session-control-messages';

export interface SessionConfigSnapshot {
  agent: string | null;
  model: string | null;
  effort: string | null;
  permissionMode: string | null;
  opencodeMode: string | null;
}

export function buildModelControlMessage(slug: string, from?: string | null): string {
  return `Change the model to ${slug}. ${buildControlMessage('model', slug, from)}`;
}

export function buildEffortControlMessage(slug: string, from?: string | null): string {
  return `Change the effort to ${slug}. ${buildControlMessage('effort', slug, from)}`;
}

export function extractSessionConfigFromInstance(
  instance: { session_config?: Record<string, unknown> | null } | null,
): SessionConfigSnapshot {
  const sc = instance?.session_config;
  if (!sc) return { agent: null, model: null, effort: null, permissionMode: null, opencodeMode: null };

  const agent = typeof sc.agent === 'string' ? sc.agent : null;
  const model = typeof sc.model === 'string' ? sc.model : null;
  const permissionMode = typeof sc.permission_mode === 'string' ? sc.permission_mode : null;
  const opencodeMode = typeof sc.opencode_mode === 'string' ? sc.opencode_mode : null;

  let effort: string | null = null;
  if (typeof sc.thinking_effort === 'string') effort = sc.thinking_effort;
  else if (typeof sc.reasoning_effort === 'string') effort = sc.reasoning_effort;

  return { agent, model, effort, permissionMode, opencodeMode };
}

/**
 * Live, switchable models/modes an ACP agent (cursor / gemini / copilot / kimi
 * / …) advertised onto `session_config` via its `session/new` response — the
 * same `available_models` / `available_modes` lists the mobile app reads
 * (`agent_chat_model.dart` `acpAvailable*`). Lets the web gear show a real
 * config panel for agents the static catalog doesn't cover.
 */
export interface AcpControlsSnapshot {
  /** With whatever the agent said about each (efforts, default, grouping). */
  models: CachedAgentEntry[];
  modes: { value: string; label: string }[];
  currentModel: string | null;
  currentMode: string | null;
}

function parseEntryList(raw: unknown): CachedAgentEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: CachedAgentEntry[] = [];
  for (const e of raw) {
    if (e && typeof e === 'object' && (e as { id?: unknown }).id != null) {
      const entry = e as Record<string, unknown>;
      const id = String(entry.id);
      const label = String(entry.label ?? id);
      // A running session pins whatever its daemon reported at bring-up, so an
      // older daemon's `(provider)` suffix persists for that session's whole
      // life. Strip it here rather than waiting for a restart.
      const parsed: CachedAgentEntry = { id, label: normalizeModelLabel(id, label) };
      if (Array.isArray(entry.efforts)) {
        parsed.efforts = entry.efforts.filter((x): x is string => typeof x === 'string');
      }
      if (typeof entry.default_effort === 'string') parsed.default_effort = entry.default_effort;
      if (entry.is_default === true) parsed.is_default = true;
      if (entry.more === true) parsed.more = true;
      if (entry.hidden === true) parsed.hidden = true;
      if (typeof entry.family === 'string') parsed.family = entry.family;
      if (typeof entry.family_label === 'string') parsed.family_label = entry.family_label;
      if (typeof entry.effort === 'string') parsed.effort = entry.effort;
      out.push(parsed);
    }
  }
  return out;
}

export function extractAcpControlsFromInstance(
  instance: { session_config?: Record<string, unknown> | null } | null,
): AcpControlsSnapshot {
  const sc = instance?.session_config;
  if (!sc) return { models: [], modes: [], currentModel: null, currentMode: null };

  const models = parseEntryList(sc.available_models);
  const modes = parseEntryList(sc.available_modes).map((e) => ({ value: e.id, label: e.label }));
  const currentModel =
    typeof sc.current_model === 'string' ? sc.current_model
      : typeof sc.model === 'string' ? sc.model
      : null;
  const currentMode =
    typeof sc.current_mode === 'string' ? sc.current_mode
      : typeof sc.permission_mode === 'string' ? sc.permission_mode
      : null;

  return { models, modes, currentModel, currentMode };
}

/**
 * Whether the session's picker needs the machine's list (`runningSessionAgent`).
 * `picked` is a model switched to in this view.
 */
export function runningModelUnlisted(
  instance: { session_config?: Record<string, unknown> | null } | null,
  picked: string | null,
): boolean {
  const live = extractAcpControlsFromInstance(instance);
  const running = picked ?? extractSessionConfigFromInstance(instance).model ?? live.currentModel;
  return !!running && !live.models.some((m) => m.id === running);
}
