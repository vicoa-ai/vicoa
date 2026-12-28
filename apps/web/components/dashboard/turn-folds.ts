/**
 * A finished turn folds its work behind one "Worked for 1m 5s" row. Folding
 * works on the built transcript rows, so the rows a fold hides are the same
 * rows (same keys) it shows again when opened.
 */

import { agentReportOf } from '@/lib/agent-chat-messages';
import type { MessageResponse } from '@/lib/backend-api';
import { isControlEnvelope, isInterruptControlMessage, isPersistOnlyMessage } from '@/lib/control-messages';
import { messageSortKey, parseUTCTimestamp } from '@/lib/message-grouping';
import { extractMessageOptions } from '@/components/ui/message-markdown-utils';
import { parseAskUserQuestionPayload } from '@/components/dashboard/ask-user-question-panel';
import { getMessageVisibleText } from '@/components/dashboard/chat-message-item';
import { parseQueuePayload } from '@/components/dashboard/queue-status';
import { parseThinkingPayload } from '@/components/dashboard/thinking-card';
import { isToolUseContent } from '@/components/dashboard/tool-use-parsing';
import type { TranscriptItem } from '@/components/dashboard/session-transcript';

export interface TurnFold {
  /** Row key of the fold's header. */
  key: string;
  /** Key of the user message the turn answers; the header goes right after it. */
  afterKey: string;
  lastReplyKey: string;
  hiddenKeys: string[];
  /** From the prompt to the last reply; null when either time is unreadable. */
  durationMs: number | null;
}

const FOLD_KEY_PREFIX = 'fold-';

/** Fold headers share the expansion set with tool runs. */
export function isTurnFoldKey(key: string): boolean {
  return key.startsWith(FOLD_KEY_PREFIX);
}

/** `aside` is a line of Vicoa's own between two of the agent's messages. */
type RowRole = 'user' | 'reply' | 'work' | 'keep' | 'aside';

export function isUserMessage(message: MessageResponse): boolean {
  const sender = message.sender_type.toLowerCase();
  return sender === 'user' || sender === 'human';
}

function hasAnswerPanel(message: MessageResponse): boolean {
  return parseAskUserQuestionPayload(message) !== null || extractMessageOptions(message.content).options.length > 0;
}

function roleOf(item: TranscriptItem): RowRole {
  switch (item.type) {
    case 'tool-group':
    case 'subagent-group':
      return 'work';
    case 'agent-line':
      return 'aside';
    case 'message': {
      const { message } = item;
      if (isUserMessage(message)) return 'user';
      if (hasAnswerPanel(message) || agentReportOf(message)) return 'keep';
      if (parseThinkingPayload(message) || isToolUseContent(getMessageVisibleText(message))) return 'work';
      return 'reply';
    }
    default:
      return 'keep';
  }
}

function timeOf(stamp: string): number {
  return stamp ? parseUTCTimestamp(stamp).getTime() : Number.NaN;
}

function duration(prompt: MessageResponse, reply: MessageResponse): number | null {
  const ms = timeOf(reply.created_at) - timeOf(messageSortKey(prompt));
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

// Measured over about 600 turns: under 1% of progress notes reach 200, and a
// closing remark after an answer mostly stays under 300.
const CLOSING_REMARK_MAX_LENGTH = 300;
const ANSWER_MIN_LENGTH = 200;
const ANSWER_TO_REMARK_RATIO = 2;
const MAX_TOOLS_BEFORE_REMARK = 3;

const CJK_CHARACTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

/** Length in Latin characters; a CJK character says about as much as three. */
function readingLength(message: MessageResponse): number {
  const text = getMessageVisibleText(message).trim();
  return text.length + 2 * (text.match(CJK_CHARACTER)?.length ?? 0);
}

function toolCount(item: TranscriptItem): number {
  if (item.type === 'tool-group' || item.type === 'subagent-group') return item.messages.length;
  return item.type === 'message' && !parseThinkingPayload(item.message) ? 1 : 0;
}

function answerBeforeClosingRemark(
  items: TranscriptItem[],
  roles: RowRole[],
  start: number,
  lastReply: number,
): number {
  const remark = items[lastReply];
  if (remark.type !== 'message') return -1;
  const remarkLength = readingLength(remark.message);
  if (remarkLength > CLOSING_REMARK_MAX_LENGTH) return -1;
  const answerLength = Math.max(ANSWER_MIN_LENGTH, remarkLength * ANSWER_TO_REMARK_RATIO);
  let tools = 0;
  for (let index = lastReply - 1; index > start; index--) {
    const item = items[index];
    if (roles[index] === 'aside') continue;
    if (roles[index] === 'work') {
      tools += toolCount(item);
      if (tools > MAX_TOOLS_BEFORE_REMARK) return -1;
    } else if (roles[index] === 'reply' && item.type === 'message') {
      if (readingLength(item.message) >= answerLength) return index;
    } else {
      return -1;
    }
  }
  return -1;
}

function startsTurn(item: TranscriptItem): boolean {
  if (item.type !== 'message' || !isUserMessage(item.message)) return false;
  const { content } = item.message;
  return !isControlEnvelope(content) || isPersistOnlyMessage(content);
}

function isStop(item: TranscriptItem): boolean {
  return item.type === 'message' && isUserMessage(item.message) && isInterruptControlMessage(item.message.content);
}

function isSteer(item: TranscriptItem): boolean {
  return item.type === 'message' && isUserMessage(item.message) && parseQueuePayload(item.message)?.steered === true;
}

export function computeTurnFolds(items: TranscriptItem[], options: { lastTurnLive: boolean }): TurnFold[] {
  const roles = items.map(roleOf);
  const userIndices = roles.flatMap((role, index) => (role === 'user' ? [index] : []));
  const newestTurn = items.findLastIndex(startsTurn);
  const newestTurnOpen = options.lastTurnLive || items.findLastIndex(isStop) > newestTurn;
  const folds: TurnFold[] = [];
  userIndices.forEach((start, turn) => {
    if (newestTurnOpen && start >= newestTurn) return;
    const end = turn === userIndices.length - 1 ? items.length : userIndices[turn + 1];
    let lastReply = -1;
    for (let index = end - 1; index > start; index--) {
      if (roles[index] === 'reply') {
        lastReply = index;
        break;
      }
    }
    if (lastReply < 0) return;
    const turnEnd = userIndices.slice(turn + 1).find((index) => startsTurn(items[index]) || isStop(items[index]));
    // No closing answer sums up a turn the user cut short, so all its prose stays.
    const cutShort = turnEnd !== undefined && (isStop(items[turnEnd]) || isSteer(items[turnEnd]));
    const steerReply = isSteer(items[start]) ? roles.indexOf('reply', start) : -1;
    const answer = answerBeforeClosingRemark(items, roles, start, lastReply);
    const hiddenKeys: string[] = [];
    for (let index = start + 1; index < lastReply; index++) {
      if (index === answer || index === steerReply) continue;
      const item = items[index];
      const asked = item.type === 'message' && item.message.requires_user_input;
      if (roles[index] === 'work' || (roles[index] === 'reply' && !asked && !cutShort)) hiddenKeys.push(item.key);
    }
    if (hiddenKeys.length === 0) return;
    const prompt = items[start];
    const reply = items[lastReply];
    if (prompt.type !== 'message' || reply.type !== 'message') return;
    folds.push({
      key: `${FOLD_KEY_PREFIX}${prompt.key}`,
      afterKey: prompt.key,
      lastReplyKey: reply.key,
      hiddenKeys,
      durationMs: duration(prompt.message, reply.message),
    });
  });
  return folds;
}

export function applyTurnFolds(
  items: TranscriptItem[],
  folds: TurnFold[],
  expanded: ReadonlySet<string>,
): TranscriptItem[] {
  if (folds.length === 0) return items;
  const foldAfter = new Map(folds.map((fold) => [fold.afterKey, fold]));
  const foldHiding = new Map(folds.flatMap((fold) => fold.hiddenKeys.map((key) => [key, fold] as const)));
  const rows: TranscriptItem[] = [];
  for (const item of items) {
    const hiddenBy = foldHiding.get(item.key);
    if (hiddenBy && (item.type === 'message' || item.type === 'tool-group' || item.type === 'subagent-group')) {
      if (expanded.has(hiddenBy.key)) rows.push({ ...item, inFold: true });
      continue;
    }
    rows.push(item);
    const fold = foldAfter.get(item.key);
    if (fold) {
      rows.push({ type: 'work-fold', key: fold.key, durationMs: fold.durationMs, expanded: expanded.has(fold.key) });
    }
  }
  return rows;
}

export function formatWorkDuration(ms: number): string {
  if (ms < 10_000) return `${Math.max(0.1, Math.round(ms / 100) / 10)}s`;
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    const seconds = totalSeconds % 60;
    return seconds ? `${totalMinutes}m ${seconds}s` : `${totalMinutes}m`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
}
