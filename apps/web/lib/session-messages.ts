import type { MessageResponse } from '@/lib/backend-api';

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

export type SessionEventTone = 'neutral' | 'warning' | 'error' | 'success';

interface SessionEventStyle {
  /** Follows the session's title. */
  words: string;
  tone: SessionEventTone;
  /** Absent when the words say it all. */
  showBodyLabel?: string;
}

const SESSION_EVENTS: Record<SessionEvent, SessionEventStyle> = {
  turn_ended: { words: 'finished its turn', tone: 'neutral', showBodyLabel: 'Show reply' },
  asks: { words: 'is asking something', tone: 'warning', showBodyLabel: 'Show question' },
  interrupted: { words: 'was stopped by the user', tone: 'neutral' },
  rate_limited: { words: 'reached a usage limit', tone: 'warning', showBodyLabel: 'Show reply' },
  limit_over: { words: 'can continue, its usage limit has reset', tone: 'warning' },
  failed: { words: 'failed', tone: 'error', showBodyLabel: 'Show reason' },
  killed: { words: 'was killed', tone: 'error' },
  offline: { words: 'went offline', tone: 'warning' },
  agent_stopped: { words: 'stopped before finishing', tone: 'warning' },
  recovered: { words: 'is back online', tone: 'success' },
};

export interface SessionMessage {
  fromSessionId: string;
  title: string | null;
  /** Something that happened to the sender, rather than something it wrote. */
  event: SessionEventStyle | null;
  isAnswer: boolean;
  /** Without the header line written for the agent. */
  body: string;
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
  const event = metadata?.session_event;
  return {
    fromSessionId,
    title: typeof title === 'string' && title ? title : null,
    event: isSessionEvent(event) ? SESSION_EVENTS[event] : null,
    isAnswer: typeof metadata?.answers === 'string',
    body: header ? message.content.slice(header[0].length) : message.content,
  };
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
