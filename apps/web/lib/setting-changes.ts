/**
 * The "Opus 5.6 High → Fable 5.2 Max" lines in a chat: what the user changed
 * the session to, read from the messages that changed it. Those messages also
 * tell which agent answered which part of the chat.
 */

import type { MessageResponse } from '@/lib/backend-api';
import { CONTROL_COMMAND_JSON_REGEX, isControlEnvelope, parseControlCommand } from '@/lib/control-messages';
import { refusedModeChanges } from '@/lib/mode-refusals';
import { isFromUser, runWithOf, wasSteered, type RunSettings, type RunWith } from '@/lib/run-with';

type Setting = 'model' | 'effort' | 'mode';

/** With `to.agent` it is a change of agent, and holds what each one runs with. */
export interface SettingChange {
  /** A value is missing when the message didn't say what it replaced. */
  from: RunSettings;
  to: RunSettings;
}

export interface SettingChanges {
  /** By the id of the message each is drawn before. */
  lines: ReadonlyMap<string, SettingChange>;
  /** Messages the lines speak for. */
  hidden: ReadonlySet<string>;
  /** The agent each message was for or from, by message id. Empty in a chat
   *  that had one agent. */
  agents: ReadonlyMap<string, string>;
}

const SETTING_OF_CONTROL: Record<string, Setting> = {
  model: 'model',
  effort: 'effort',
  permission_mode: 'mode',
  agent_type: 'mode',
};

/** How the runners confirm a change. Anything else they say about one (it
 *  failed, it waits for a new session) stays in the chat. */
const CONFIRMATIONS: Record<Setting, RegExp> = {
  model: /^Model changed to \S+$/i,
  effort: /^(?:Thinking )?effort changed to \S+$/i,
  mode: /^(?:Permission mode|Mode|Agent) changed to [^\n—]{1,80}$/i,
};

function settingControl(message: MessageResponse): { setting: Setting; from?: string; to: string } | null {
  if (!isControlEnvelope(message.content)) return null;
  const tokens = message.content.match(CONTROL_COMMAND_JSON_REGEX) ?? [];
  if (tokens.length !== 1) return null;
  const control = parseControlCommand(tokens[0]);
  const setting = SETTING_OF_CONTROL[control?.setting ?? ''];
  if (!setting || typeof control?.value !== 'string' || !control.value) return null;
  return { setting, from: typeof control.from === 'string' ? control.from : undefined, to: control.value };
}

export function isSettingControl(message: MessageResponse): boolean {
  return settingControl(message) !== null;
}

function confirms(content: string, setting: Setting): boolean {
  return CONFIRMATIONS[setting].test(content.trim());
}

function add(change: SettingChange, setting: Setting, from: string | undefined, to: string): SettingChange {
  const first = setting in change.to ? change.from[setting] : from;
  const next: SettingChange = { from: { ...change.from }, to: { ...change.to, [setting]: to } };
  if (first === undefined) delete next.from[setting];
  else next.from[setting] = first;
  if (first === to) {
    delete next.from[setting];
    delete next.to[setting];
  }
  return next;
}

function addRunSettings(change: SettingChange, from: RunSettings, to: RunSettings): SettingChange {
  let next = change;
  if (to.model) next = add(next, 'model', from.model, to.model);
  if (to.effort) next = add(next, 'effort', from.effort, to.effort);
  return next;
}

const NOTHING: SettingChange = { from: {}, to: {} };

function agentRun({ agent, model, effort }: RunSettings): RunSettings {
  return { ...(agent ? { agent } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
}

/** `messages` in the order the chat shows them. */
export function readSettingChanges(messages: readonly MessageResponse[]): SettingChanges {
  const lines = new Map<string, SettingChange>();
  const hidden = new Set<string>();
  const unconfirmed = new Set<Setting>();
  const refused = refusedModeChanges(messages);
  let lastRefusal: { asked: string; kept: string | undefined } | null = null;
  // Changes with nothing said between them share one line, drawn at the first.
  let lineAt: string | null = null;
  let steeredIn = NOTHING;
  const agents = new Map<string, string>();
  // What the messages so far say runs. Until one names the agent, it is unknown
  // whose they are.
  let runs: RunSettings = {};
  const unnamed: string[] = [];

  const draw = (messageId: string, change: (line: SettingChange) => SettingChange) => {
    lineAt ??= messageId;
    lines.set(lineAt, change(lines.get(lineAt) ?? NOTHING));
  };

  const switchAgent = (messageId: string, asked: RunWith) => {
    const before = runs.agent && asked.replaces.agent !== runs.agent ? runs : asked.replaces;
    lines.set(messageId, { from: agentRun(before), to: agentRun(asked) });
    if (before.agent) for (const id of unnamed.splice(0)) agents.set(id, before.agent);
    runs = agentRun(asked);
  };

  const changeRun = (messageId: string, asked: RunWith | null, waited: SettingChange) => {
    draw(messageId, (line) => {
      const next = addRunSettings(line, waited.from, waited.to);
      if (!asked) return next;
      return addRunSettings(next, asked.replaces.agent === asked.agent ? asked.replaces : runs, asked);
    });
    runs = { ...runs, ...agentRun(waited.to), ...(asked ? agentRun(asked) : {}) };
  };

  for (const message of messages) {
    if (runs.agent) agents.set(message.id, runs.agent);
    else unnamed.push(message.id);
    if (!isFromUser(message)) {
      const confirmed = [...unconfirmed].find((setting) => confirms(message.content, setting));
      if (confirmed) {
        unconfirmed.delete(confirmed);
        hidden.add(message.id);
      } else {
        lineAt = null;
      }
      continue;
    }
    const control = settingControl(message);
    if (control) {
      hidden.add(message.id);
      let { from } = control;
      if (control.setting === 'mode') {
        // A client that missed the refusal says it replaced the refused mode.
        if (lastRefusal && from === lastRefusal.asked) from = lastRefusal.kept;
        lastRefusal = refused.has(message.id) ? { asked: control.to, kept: from } : null;
        if (lastRefusal) continue;
      }
      unconfirmed.add(control.setting);
      draw(message.id, (line) => add(line, control.setting, from, control.to));
      continue;
    }
    const asked = runWithOf(message);
    const staysWith = !asked?.agent || asked.agent === (runs.agent ?? asked.replaces.agent);
    if (wasSteered(message)) {
      if (asked && staysWith) steeredIn = addRunSettings(steeredIn, asked.replaces, asked);
    } else if (!isControlEnvelope(message.content)) {
      const waited = steeredIn;
      steeredIn = NOTHING;
      if (asked && !staysWith) {
        switchAgent(message.id, asked);
        if (runs.agent) agents.set(message.id, runs.agent);
      } else if (asked || waited !== NOTHING) {
        changeRun(message.id, asked, waited);
      }
    }
    lineAt = null;
  }
  for (const [messageId, { to }] of lines) {
    if (Object.keys(to).length === 0) lines.delete(messageId);
  }
  return { lines, hidden, agents };
}
