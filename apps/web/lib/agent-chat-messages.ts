import type { AgentDocumentName, MessageResponse } from '@/lib/backend-api';

/**
 * What Vicoa itself writes into an agent's sessions: a change to its
 * instructions or its memory, the result of a scheduled run. They are stored as
 * agent messages. The wire format is the backend's `protocol/agent_chat.py`.
 */

type Written = Pick<MessageResponse, 'message_metadata'>;

export interface DocumentLine {
  document: AgentDocumentName;
  agentProfileId: string;
  /** The version the change made, which is what undoing it takes. */
  revision: number;
  words: string;
  undone: boolean;
}

export interface AgentReport {
  sessionId: string;
  title: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type Change = Record<string, unknown>;
type ChangeWords = Record<string, (line: string, change: Change) => string>;

/** How many lines going through a chat added, reworded and dropped. */
function tidied(_line: string, change: Change): string {
  const counts = [change.saved, change.changed, change.removed].map((count) => (typeof count === 'number' ? count : 0));
  const parts = ['saved', 'changed', 'removed'].flatMap((what, i) => (counts[i] ? [`${counts[i]} ${what}`] : []));
  return ['Tidied its memory', ...(parts.length ? [parts.join(', ')] : [])].join(': ');
}

const WORDS: Record<AgentDocumentName, ChangeWords> = {
  memory: {
    remember: (line) => `Saved to memory: ${line}`,
    forget: (line) => `Removed from memory: ${line}`,
    edit: () => 'Rewrote its memory',
    tidy: tidied,
  },
  instructions: {
    remember: (line) => `Added to its instructions: ${line}`,
    forget: (line) => `Removed from its instructions: ${line}`,
    edit: () => 'Rewrote its instructions',
  },
};

const METADATA_KEY = {
  memory: 'agent_memory',
  instructions: 'agent_instructions',
} as const;

function documentLineOf(document: AgentDocumentName, value: unknown): DocumentLine | null {
  if (!isRecord(value)) return null;
  const { action, line, revision, agent_profile_id: agentProfileId } = value;
  const known = WORDS[document];
  const words = typeof action === 'string' && Object.hasOwn(known, action) ? known[action] : null;
  if (!words || typeof revision !== 'number' || typeof agentProfileId !== 'string') return null;
  return {
    document,
    agentProfileId,
    revision,
    words: words(typeof line === 'string' ? line : '', value),
    undone: value.undone === true,
  };
}

/** Null for everything that is a message someone wrote. */
export function agentLineOf({ message_metadata: metadata }: Written): DocumentLine | null {
  return (
    documentLineOf('memory', metadata?.[METADATA_KEY.memory]) ??
    documentLineOf('instructions', metadata?.[METADATA_KEY.instructions])
  );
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

/** The metadata of a line about `document` once its change was taken back. */
export function asUndone(
  metadata: MessageResponse['message_metadata'],
  document: AgentDocumentName,
): Record<string, unknown> {
  const key = METADATA_KEY[document];
  const change = metadata?.[key];
  return { ...metadata, [key]: { ...(isRecord(change) ? change : {}), undone: true } };
}
