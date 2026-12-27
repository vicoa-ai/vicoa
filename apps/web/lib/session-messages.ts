import type { MessageResponse } from '@/lib/backend-api';
import { descriptionPreview } from '@/lib/description-preview';

/**
 * Messages one agent session sent to another. They are stored as user
 * messages, so everything that lists or delivers messages carries them, and
 * must not be drawn as something the user typed. The wire format is the
 * backend's `protocol/session_messages.py`.
 */

export type SessionEvent =
  | 'turn_ended'
  | 'asks'
  | 'interrupted'
  | 'rate_limited'
  | 'limit_over'
  | 'failed'
  | 'killed'
  | 'offline'
  | 'agent_stopped'
  | 'recovered';

export type SessionEventTone = 'neutral' | 'warning' | 'error';

interface SessionEventStyle {
  /** Follows the session's title. */
  words: string;
  tone: SessionEventTone;
}

const SESSION_EVENTS: Record<SessionEvent, SessionEventStyle> = {
  turn_ended: { words: 'finished its turn', tone: 'neutral' },
  asks: { words: 'is asking', tone: 'warning' },
  interrupted: { words: 'was stopped by the user', tone: 'neutral' },
  rate_limited: { words: 'reached a usage limit', tone: 'warning' },
  limit_over: { words: 'can continue, its usage limit has reset', tone: 'neutral' },
  failed: { words: 'failed', tone: 'error' },
  killed: { words: 'was killed', tone: 'error' },
  offline: { words: 'went offline', tone: 'warning' },
  agent_stopped: { words: 'stopped before finishing', tone: 'warning' },
  recovered: { words: 'is back online', tone: 'neutral' },
};

export interface SessionMessage {
  fromSessionId: string;
  title: string | null;
  agentTypeName: string | null;
  /** Something that happened to the sender, rather than something it wrote. */
  event: SessionEventStyle | null;
  isAnswer: boolean;
  /** It takes the user's part here: the session that started this one says what
   *  to do, or answers for the user. Any other is news of how something went. */
  isInstruction: boolean;
  /** Without what was written for the agent: the header line and, of an event,
   *  all but its detail. */
  body: string;
}

const KEY_PREFIX = 'session-message-';

/** Opened reports share the transcript's expansion set with folds and tool runs. */
export function sessionMessageKey(messageId: string): string {
  return `${KEY_PREFIX}${messageId}`;
}

export function isSessionMessageKey(key: string): boolean {
  return key.startsWith(KEY_PREFIX);
}

const HEADER =
  /^\[From agent session (?:"([^\n]*)" )?\([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\)\](?:\n|$)/i;

export function opensWithSessionHeader(content: string): boolean {
  return HEADER.test(content);
}

function isSessionEvent(value: unknown): value is SessionEvent {
  return typeof value === 'string' && Object.hasOwn(SESSION_EVENTS, value);
}

export function sessionMessageOf(
  message: Pick<MessageResponse, 'content' | 'message_metadata' | 'sender_type'>,
): SessionMessage | null {
  if (message.sender_type.toLowerCase() !== 'user') return null;
  const metadata = message.message_metadata;
  const fromSessionId = metadata?.from_session_id;
  if (typeof fromSessionId !== 'string') return null;
  const header = HEADER.exec(message.content);
  const title = metadata?.from_session_title ?? header?.[1];
  const agentTypeName = metadata?.from_session_agent;
  const event = isSessionEvent(metadata?.session_event) ? SESSION_EVENTS[metadata.session_event] : null;
  const isAnswer = typeof metadata?.answers === 'string';
  const detail = metadata?.session_event_detail;
  const written = header ? message.content.slice(header[0].length) : message.content;
  return {
    fromSessionId,
    title: typeof title === 'string' && title ? title : null,
    agentTypeName: typeof agentTypeName === 'string' && agentTypeName ? agentTypeName : null,
    event,
    isAnswer,
    isInstruction: isAnswer || metadata?.from_starter === true,
    body: event ? (typeof detail === 'string' ? detail : '') : written,
  };
}

/** The body's first line, as plain text. */
export function firstLine(body: string): string {
  return descriptionPreview(body).split('\n')[0].trim();
}

/** On one line, to follow the sender's title. */
export function sessionMessageLine({ event, body }: SessionMessage): string {
  const line = firstLine(body);
  if (!event) return line;
  return line ? `${event.words}: ${line}` : event.words;
}

export function messagePreview(text: string): string {
  const header = HEADER.exec(text);
  if (!header) return text;
  return `↪ ${header[1] || 'Another session'}: ${text.slice(header[0].length)}`;
}

/** What other sessions wrote can land while the agent's question is still open,
 *  and doesn't answer it. */
export function newestBesidesSessionMessages<
  T extends Pick<MessageResponse, 'content' | 'message_metadata' | 'sender_type'>,
>(messages: readonly T[]): T | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const sent = sessionMessageOf(messages[i]);
    if (!sent || sent.isAnswer) return messages[i];
  }
  return undefined;
}
