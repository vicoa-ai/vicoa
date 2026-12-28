import type { MessageResponse } from '@/lib/backend-api';

/**
 * What Vicoa itself writes into an agent's sessions: a change to its memory,
 * the result of a scheduled run, the place where it started fresh. They are
 * stored as agent messages. The wire format is the backend's
 * `protocol/agent_chat.py`.
 */

type Written = Pick<MessageResponse, 'message_metadata'>;

export interface MemoryLine {
  kind: 'memory';
  agentProfileId: string;
  /** The version the change made, which is what undoing it takes. */
  revision: number;
  words: string;
  undone: boolean;
}

export interface FreshLine {
  kind: 'fresh';
  /** What the agent was given of the conversation before, one entry each. */
  kept: string[];
}

export type AgentLine = MemoryLine | FreshLine;

export interface AgentReport {
  sessionId: string;
  title: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function countOf(value: unknown): number {
  return typeof value === 'number' ? value : 0;
}

const MEMORY_WORDS: Record<string, { done: (line: string) => string; undone: string }> = {
  remember: { done: (line) => `Remembered: ${line}`, undone: 'Removed from memory' },
  forget: { done: (line) => `Forgot: ${line}`, undone: 'Put back in memory' },
  edit: { done: () => 'Rewrote its memory', undone: 'Put its memory back as it was' },
};

function memoryLineOf(value: unknown): MemoryLine | null {
  if (!isRecord(value)) return null;
  const { action, line, revision, agent_profile_id: agentProfileId } = value;
  const words = typeof action === 'string' && Object.hasOwn(MEMORY_WORDS, action) ? MEMORY_WORDS[action] : null;
  if (!words || typeof revision !== 'number' || typeof agentProfileId !== 'string') return null;
  const undone = value.undone === true;
  return {
    kind: 'memory',
    agentProfileId,
    revision,
    words: undone ? words.undone : words.done(typeof line === 'string' ? line : ''),
    undone,
  };
}

function freshLineOf(value: unknown): FreshLine | null {
  if (!isRecord(value)) return null;
  const memoryLines = countOf(value.memory_lines);
  const messages = countOf(value.messages);
  const sessions = (Array.isArray(value.sessions) ? value.sessions : []).filter(isRecord);
  const titles = (waiting: boolean) =>
    sessions
      .filter((session) => (session.waiting === true) === waiting)
      .map(({ title }) => (typeof title === 'string' && title ? title : 'Untitled'))
      .join(', ');
  const kept: string[] = [];
  if (memoryLines) kept.push(`Memory, ${memoryLines === 1 ? '1 line' : `${memoryLines} lines`}`);
  if (messages) kept.push(messages === 1 ? 'The last message' : `The last ${messages} messages`);
  if (titles(true)) kept.push(`Waiting on you: ${titles(true)}`);
  if (titles(false)) kept.push(`Open sessions: ${titles(false)}`);
  return { kind: 'fresh', kept };
}

/** Null for everything that is a message someone wrote. */
export function agentLineOf({ message_metadata: metadata }: Written): AgentLine | null {
  return memoryLineOf(metadata?.agent_memory) ?? freshLineOf(metadata?.started_fresh);
}

/** The run a message in an agent's chat is the result of. */
export function agentReportOf({ message_metadata: metadata }: Written): AgentReport | null {
  const report = metadata?.agent_report;
  if (!isRecord(report) || typeof report.session_id !== 'string') return null;
  return {
    sessionId: report.session_id,
    title: typeof report.title === 'string' && report.title ? report.title : 'Scheduled run',
  };
}

/** The metadata of a memory line once its change was taken back. */
export function asUndone(metadata: MessageResponse['message_metadata']): Record<string, unknown> {
  const memory = metadata?.agent_memory;
  return { ...metadata, agent_memory: { ...(isRecord(memory) ? memory : {}), undone: true } };
}

const FRESH_PREFIX = 'started-fresh-';

/** Opened lines share the transcript's expansion set with folds and tool runs. */
export function startedFreshKey(messageId: string): string {
  return `${FRESH_PREFIX}${messageId}`;
}

export function isStartedFreshKey(key: string): boolean {
  return key.startsWith(FRESH_PREFIX);
}
