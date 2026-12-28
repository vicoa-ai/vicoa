/**
 * The agent, model and effort a message asks to run with
 * (`message_metadata.run_with`). A pick in a composer is kept here until the
 * next message takes it along, so the turn that answers the message is the
 * first to run that way.
 */

import { modelToAskFor } from '@/lib/agent-catalog';
import type { MessageResponse } from '@/lib/backend-api';
import { isControlEnvelope } from '@/lib/control-messages';
import { messageSortKey } from '@/lib/message-grouping';

export interface RunSettings {
  /** Catalog id. */
  agent?: string;
  model?: string;
  effort?: string;
  /** The permission mode, or the agent mode of an agent that has those. */
  mode?: string;
}

/**
 * Holds only what changes; `replaces` has the old values of the same fields.
 * With an `agent` it holds all of that agent's settings, and `replaces` all of
 * the old agent's.
 */
export interface RunWith extends RunSettings {
  replaces: RunSettings;
}

const FIELDS = ['agent', 'model', 'effort', 'mode'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readSettings(raw: unknown): RunSettings {
  const settings: RunSettings = {};
  if (!isRecord(raw)) return settings;
  for (const field of FIELDS) {
    const value = raw[field];
    if (typeof value === 'string' && value) settings[field] = value;
  }
  return settings;
}

function isEmpty(settings: RunSettings): boolean {
  return FIELDS.every((field) => !settings[field]);
}

/** Null as well when the agent it asked for couldn't start: nothing changed. */
export function runWithOf(message: MessageResponse): RunWith | null {
  const raw = message.message_metadata?.run_with;
  if (!isRecord(raw) || raw.failed === true) return null;
  const settings = readSettings(raw);
  return isEmpty(settings) ? null : { ...settings, replaces: readSettings(raw.replaces) };
}

/** Whether the session's runner reads `run_with`. Older ones only know the
 *  control message, which takes effect at once. */
export function takesRunWith(
  instance: { session_config?: Record<string, unknown> | null } | null | undefined,
): boolean {
  return instance?.session_config?.takes_run_with === true;
}

/** What runs once the messages on their way (`settingsOnTheirWay`) have been
 *  taken. */
export function settingsAfter(running: RunSettings, sent: RunSettings): RunSettings {
  return sent.agent && sent.agent !== running.agent ? sent : { ...running, ...sent };
}

/** What is picked once a queued message goes back into the field: what it asked
 *  for, under anything picked since. */
export function pickedAfterRetrieve({ replaces: _replaces, ...asked }: RunWith, picked: RunSettings): RunSettings {
  return picked.agent ? picked : { ...asked, ...picked };
}

/** Null when the message would run with `next` anyway. */
export function runWithFor(next: RunSettings, running: RunSettings, sent: RunSettings): RunWith | null {
  const before = settingsAfter(running, sent);
  if (next.agent !== before.agent || sent.agent) {
    // The message on its way may still be cancelled, so this one asks for all
    // of it again, and says what it changes if it turns out to be the first.
    return {
      ...readSettings({ ...next, model: modelToAskFor(next.agent, next.model) }),
      replaces: readSettings(next.agent === before.agent ? running : before),
    };
  }
  const settings: RunSettings = {};
  const replaces: RunSettings = {};
  for (const field of ['model', 'effort'] as const) {
    const wanted = next[field];
    const runs = before[field];
    if (!wanted || wanted === runs) continue;
    settings[field] = wanted;
    if (runs) replaces[field] = runs;
  }
  return isEmpty(settings) ? null : { ...settings, replaces };
}

function queueOf(message: MessageResponse): { status?: unknown; steered?: unknown } {
  const queue = message.message_metadata?.queue;
  return isRecord(queue) ? queue : {};
}

/** A steered message leaves its change to the next turn. */
export function wasSteered(message: MessageResponse): boolean {
  return queueOf(message).steered === true;
}

export function isFromUser(message: Pick<MessageResponse, 'sender_type'>): boolean {
  const sender = message.sender_type.toLowerCase();
  return sender === 'user' || sender === 'human';
}

/**
 * What the messages on their way to the agent ask for: the ones still waiting,
 * and the last one it took until it answers. By then the session reports what
 * it runs with, or that it couldn't change.
 */
export function settingsOnTheirWay(messages: readonly MessageResponse[]): RunSettings {
  const asks = messages.filter((message) => isFromUser(message) && !isControlEnvelope(message.content));
  if (!asks.some(runWithOf)) return {};
  let answeredAt = '';
  for (const message of messages) {
    if (!isFromUser(message) && message.created_at > answeredAt) answeredAt = message.created_at;
  }
  const isWaiting = (message: MessageResponse) => {
    const { status } = queueOf(message);
    return status === 'queued' || status === 'steer' || message.id.startsWith('optimistic-');
  };
  let settledAt = '';
  for (const message of asks) {
    const takenAt = messageSortKey(message);
    if (isWaiting(message) || wasSteered(message) || queueOf(message).status === 'cancelled') continue;
    if (takenAt < answeredAt && takenAt > settledAt) settledAt = takenAt;
  }
  let settings: RunSettings = {};
  for (const message of asks) {
    if (queueOf(message).status === 'cancelled') continue;
    if (!isWaiting(message) && messageSortKey(message) <= settledAt) continue;
    const asked = runWithOf(message);
    if (!asked) continue;
    const wanted = readSettings(asked);
    settings = wanted.agent ? wanted : { ...settings, ...wanted };
  }
  return settings;
}

function switchesAgent(message: MessageResponse): boolean {
  if (!isFromUser(message) || queueOf(message).status === 'cancelled') return false;
  const asked = runWithOf(message);
  return !!asked?.agent && asked.agent !== asked.replaces.agent;
}

/** The part of a chat its running agent answered: from the message that brought
 *  it in. */
export function sinceAgentSwitch(messages: MessageResponse[], runningAgent: string): MessageResponse[] {
  const at = messages.findLastIndex((message) => switchesAgent(message) && runWithOf(message)?.agent === runningAgent);
  return at < 0 ? messages : messages.slice(at);
}

export interface LeftAgent {
  settings: RunSettings;
  /** The mode the next agent got in place of its own. */
  modeAfter?: string;
}

/** The agents that ran here before, by id. */
export function agentsBefore(messages: readonly MessageResponse[]): ReadonlyMap<string, LeftAgent> {
  const left = new Map<string, LeftAgent>();
  for (const message of messages) {
    const asked = switchesAgent(message) ? runWithOf(message) : null;
    if (asked?.replaces.agent) left.set(asked.replaces.agent, { settings: asked.replaces, modeAfter: asked.mode });
  }
  return left;
}

function storageKey(instanceId: string): string {
  return `picked-settings-${instanceId}`;
}

/** Kept beside the unsent draft: both wait for the same message. */
export function loadPickedSettings(instanceId: string): RunSettings {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(storageKey(instanceId)) ?? 'null');
    return readSettings(stored);
  } catch {
    // Unreadable or blocked storage: nothing was picked.
    return {};
  }
}

export function savePickedSettings(instanceId: string, picked: RunSettings): void {
  try {
    if (isEmpty(picked)) sessionStorage.removeItem(storageKey(instanceId));
    else sessionStorage.setItem(storageKey(instanceId), JSON.stringify(picked));
  } catch (err) {
    console.error('Failed to save the picked settings:', err);
  }
}
