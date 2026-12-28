'use client';

// The transcript, extracted from the session page (collaboration §8.4, P4).
//
// Two layers, so the session page and the public share viewer render the SAME
// rows without the viewer inheriting the page's composer, terminal, dashboard
// context or scroll-follow machinery:
//
// 1. `buildTranscriptItems` + `TranscriptRow` — the pure pipeline from
//    date-grouped messages to Virtuoso rows (tool-run collapsing, sub-agent
//    bucketing, the thinking indicator) and the renderer for one row. The
//    session page uses these directly inside its own Virtuoso, keeping every
//    piece of its bottom-following logic; the interactive handlers are all
//    optional so a read-only surface simply leaves them off.
// 2. `<SessionTranscript>` — a self-contained read-only list: give it messages
//    and an agent type and it renders. No context requirements: the file-link
//    and find-highlight contexts both have safe defaults, and this component
//    pins the file-link one to "no panel to open into" so paths render as text.

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';
import { ArrowDown, ChevronRight, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { arrivedKeys } from '@/lib/arrived-rows';
import { cn } from '@/lib/utils';
import { isTextSelectionClick } from '@/lib/text-selection';
import type { MessageResponse, PrincipalResponse } from '@/lib/backend-api';
import { groupMessagesByDate, messageSortKey } from '@/lib/message-grouping';
import { computeTurnEnds, type TurnMessageEntry } from '@/lib/agent-turns';
import { shouldHideControlMessage } from '@/lib/session-control-messages';
import { isActionRecord } from '@/lib/control-messages';
import { ToolUseGroup, isToolUseContent, parseToolUse } from '@/components/dashboard/tool-use-display';
import { SubagentGroup } from '@/components/dashboard/subagent-group';
import { groupSubagents } from '@/components/dashboard/subagent-grouping';
import {
  DateSeparator,
  MessageItem,
  ThinkingIndicator,
  VibingText,
  getMessageVisibleText,
  resolveAgentType,
  type UiAgentType,
} from '@/components/dashboard/chat-message-item';
import { parseAskUserQuestionPayload, type AskUserQuestionSubmitPayload } from '@/components/dashboard/ask-user-question-panel';
import { parseThinkingPayload } from '@/components/dashboard/thinking-card';
import { isPendingQueueStatus, parseQueuePayload } from '@/components/dashboard/queue-status';
import { FileLinkProvider } from '@/components/dashboard/file-link-context';
import { extractChatAttachments } from '@/components/chat-attachments';
import { descriptionPreview } from '@/lib/description-preview';
import { isSessionMessageKey, sessionMessageKey, sessionMessageOf } from '@/lib/session-messages';
import { agentLineOf, agentReportOf, type DocumentLine } from '@/lib/agent-chat-messages';
import { AgentLineRow, type DocumentLineActions } from '@/components/dashboard/agent-lines';
import { parseUserMessage, userMessagePreview } from '@/lib/user-message-parts';
import { applyTurnFolds, computeTurnFolds, formatWorkDuration, isTurnFoldKey } from '@/components/dashboard/turn-folds';
import { computeTurnFiles, turnFilesExpandedKey } from '@/components/dashboard/turn-files';
import type { EditedFileSummary } from '@/components/dashboard/tool-use-parsing';
import { SettingChangeLines, settingNamesFor, type SettingNames } from '@/components/dashboard/setting-change-line';
import { isSettingControl, readSettingChanges, type SettingChange } from '@/lib/setting-changes';

interface FoldableRow {
  inFold?: boolean;
}

interface AgentRow {
  /** Whose row it is, in a chat that had several agents. */
  agent?: string;
}

export type TranscriptItem =
  | { type: 'separator'; date: string; key: string }
  | ({ type: 'message'; message: MessageResponse; key: string } & FoldableRow & AgentRow)
  | ({ type: 'agent-line'; message: MessageResponse; line: DocumentLine; key: string } & AgentRow)
  | ({ type: 'tool-group'; messages: MessageResponse[]; key: string } & FoldableRow & AgentRow)
  | ({
      type: 'subagent-group';
      messages: MessageResponse[];
      subagentType: string;
      description: string;
      key: string;
    } & FoldableRow &
      AgentRow)
  | ({
      type: 'setting-change';
      change: SettingChange;
      /** Made by the message right below it, so the two appear together. */
      sentWithMessage: boolean;
      key: string;
    } & AgentRow)
  | { type: 'thinking'; key: string }
  | { type: 'work-fold'; key: string; durationMs: number | null; expanded: boolean };

const USER_SENDER_TYPES = new Set(['user', 'human', 'USER', 'HUMAN']);

export function isUserMessage(message: MessageResponse): boolean {
  return USER_SENDER_TYPES.has(message.sender_type);
}

function agentNameFor(item: TranscriptItem, sessionAgent: string | null | undefined): string | undefined {
  return ('agent' in item && item.agent) || sessionAgent || undefined;
}

export function itemAgentType(item: TranscriptItem, sessionAgent: string | null | undefined): UiAgentType {
  return resolveAgentType(agentNameFor(item, sessionAgent));
}

/**
 * Flatten date groups into Virtuoso rows. Keys are stable per item (separators
 * use the date + first id, messages their id, tool runs their first id) so
 * Virtuoso preserves scroll position when older history is prepended and a
 * streaming run keeps its expansion state as it grows.
 */
export function buildTranscriptItems(
  groupedMessages: { date: string; messages: MessageResponse[] }[],
  options: { agentTypeName?: string | null; showThinking?: boolean },
): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  const settings = readSettingChanges(groupedMessages.flatMap((group) => group.messages));
  const agentRow = (message: MessageResponse): AgentRow => {
    const agent = settings.agents.get(message.id);
    return agent ? { agent } : {};
  };
  for (const group of groupedMessages) {
    const filtered = group.messages.filter(
      (msg) =>
        msg.content.trim() !== 'Waiting for your input...' &&
        !shouldHideControlMessage(msg) &&
        (!settings.hidden.has(msg.id) || settings.lines.has(msg.id)),
    );
    if (filtered.length === 0) continue;
    const firstId = filtered[0].id;
    items.push({ type: 'separator', date: group.date, key: `sep-${group.date}-${firstId}` });
    // Sub-agent (Task tool) child messages are bucketed by tool_use_id,
    // anchored at each group's first occurrence, BEFORE tool-run collapsing
    // runs below — so interleaved parallel sub-agents form separate groups
    // instead of their messages getting folded into the flat tool-group
    // stream. Non-subagent messages pass through untouched, in place.
    const subagentBucketed = groupSubagents(filtered);

    // Consecutive agent tool-use messages collapse into one 'tool-group'
    // item ("N tool uses"); a run of one renders as a single tool line.
    let toolRun: MessageResponse[] = [];
    const flushToolRun = () => {
      if (toolRun.length === 0) return;
      items.push({ type: 'tool-group', messages: toolRun, key: `tools-${toolRun[0].id}`, ...agentRow(toolRun[0]) });
      toolRun = [];
    };
    for (const bucketed of subagentBucketed) {
      // A subagent-group is an opaque boundary for tool-run collapsing —
      // like an interactive message, it flushes whatever run preceded it
      // and is pushed as-is (its children render as full messages inside).
      if (bucketed.type === 'subagent-group') {
        flushToolRun();
        items.push({ ...bucketed, ...agentRow(bucketed.messages[0]) });
        continue;
      }
      const msg = bucketed.message;
      const change = settings.lines.get(msg.id);
      if (change) {
        flushToolRun();
        const sentWithMessage = !settings.hidden.has(msg.id);
        items.push({ type: 'setting-change', change, sentWithMessage, key: `set-${msg.id}`, ...agentRow(msg) });
        if (!sentWithMessage) continue;
      }
      const line = USER_SENDER_TYPES.has(msg.sender_type) ? null : agentLineOf(msg);
      if (line) {
        flushToolRun();
        items.push({ type: 'agent-line', message: msg, line, key: msg.id });
        continue;
      }
      // Interactive messages (AskUserQuestion, permission prompts) look like
      // tool uses but must render through MessageItem so their panels show;
      // reasoning rows render as their own collapsed "Thinking" card.
      const isInteractive =
        msg.requires_user_input ||
        parseAskUserQuestionPayload(msg) !== null ||
        parseThinkingPayload(msg) !== null;
      const isToolUse =
        !isInteractive &&
        !USER_SENDER_TYPES.has(msg.sender_type) &&
        parseToolUse(msg.content, resolveAgentType(settings.agents.get(msg.id) ?? (options.agentTypeName || undefined))) !==
          null;
      if (isToolUse) {
        toolRun.push(msg);
      } else {
        flushToolRun();
        items.push({ type: 'message', message: msg, key: msg.id, ...agentRow(msg) });
      }
    }
    flushToolRun();
  }
  if (options.showThinking) {
    items.push({ type: 'thinking', key: 'thinking' });
  }
  return items;
}

/**
 * Turn-end lookup for the hover footer: only the last agent message of each
 * run since the previous user message carries copy/fork, and copying it yields
 * that whole turn. Derived from the built items so it sees exactly what
 * renders — anything folded into a tool-group or thinking card is inside the
 * turn but never anchors it.
 */
export function computeTranscriptTurns(items: TranscriptItem[]): Map<string, string> {
  const entries: TurnMessageEntry[] = [];
  for (const item of items) {
    if (item.type !== 'message') continue;
    const text = getMessageVisibleText(item.message);
    entries.push({ id: item.message.id, kind: turnKind(item.message, text), text });
  }
  return computeTurnEnds(entries);
}

function turnKind(message: MessageResponse, text: string): TurnMessageEntry['kind'] {
  if (USER_SENDER_TYPES.has(message.sender_type)) return 'user';
  if (agentReportOf(message)) return 'report';
  return parseThinkingPayload(message) || isToolUseContent(text) ? 'other' : 'agent';
}

export interface TranscriptPrompt {
  key: string;
  itemIndex: number;
  prompt: string;
  /** The turn's last agent reply so far, as plain text. */
  reply: string | null;
}

// A preview is clamped to a line or three; the cap only keeps the string small.
const PREVIEW_CHARS = 400;

function previewLine(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS).trimEnd()}…` : line;
}

function promptPreview(message: MessageResponse): string {
  const text = getMessageVisibleText(message);
  const typed = previewLine(userMessagePreview(text));
  if (typed) return typed;
  const passage = parseUserMessage(text).passages[0];
  if (passage) return previewLine(passage.comment || passage.quote);
  const attachments = extractChatAttachments(message.message_metadata).length;
  if (attachments === 0) return '';
  return attachments === 1 ? '1 attachment' : `${attachments} attachments`;
}

function replyPreview(text: string): string | null {
  return previewLine(descriptionPreview(text.slice(0, 4 * PREVIEW_CHARS))) || null;
}

function isReport(message: MessageResponse): boolean {
  return sessionMessageOf(message)?.isInstruction === false;
}

export function computeTranscriptPrompts(items: TranscriptItem[]): TranscriptPrompt[] {
  const prompts: TranscriptPrompt[] = [];
  const lastReplies: string[] = [];
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    if (item.type !== 'message') continue;
    const { message } = item;
    if (isReport(message)) continue;
    if (USER_SENDER_TYPES.has(message.sender_type)) {
      prompts.push({ key: item.key, itemIndex: index, prompt: promptPreview(message), reply: null });
      lastReplies.push('');
      continue;
    }
    if (prompts.length === 0 || parseAskUserQuestionPayload(message)) continue;
    const text = getMessageVisibleText(message);
    if (turnKind(message, text) === 'agent' && text.trim()) lastReplies[lastReplies.length - 1] = text;
  }
  return prompts.map((prompt, position) => {
    const reply = lastReplies[position];
    return reply ? { ...prompt, reply: replyPreview(reply) } : prompt;
  });
}

/** Whether a list has any real message rows (a lone thinking item doesn't count). */
export function hasTranscriptMessages(items: TranscriptItem[]): boolean {
  return items.some(
    (it) =>
      it.type === 'message' || it.type === 'agent-line' || it.type === 'tool-group' || it.type === 'subagent-group',
  );
}

/** Vertical padding on one transcript row's shell, in px. */
export interface RowSpacing {
  top: number;
  bottom: number;
}

// The outer margins each row kind used to carry.
function rowMargins(item: TranscriptItem): RowSpacing {
  switch (item.type) {
    case 'separator':
      return { top: 24, bottom: 24 };
    case 'thinking':
      return { top: 12, bottom: 12 };
    case 'message':
      if (isReport(item.message)) return { top: 8, bottom: 8 };
      if (agentReportOf(item.message)) return { top: 16, bottom: 4 };
      return isUserMessage(item.message) ? { top: 24, bottom: 24 } : { top: 0, bottom: 4 };
    case 'agent-line':
      return { top: 8, bottom: 8 };
    case 'work-fold':
      return { top: 0, bottom: 8 };
    case 'setting-change':
      return { top: 20, bottom: 20 };
    default:
      return { top: 0, bottom: 4 };
  }
}

/**
 * Row spacing as shell padding, keyed by item key. A margin collapses outside
 * the box Virtuoso measures, so a row mounting or unmounting at the render
 * band's edge changed the scroll height unseen; at the bottom of the list that
 * looped into a bounce. Each gap is the larger of the two rows' margins, as
 * collapsing gave, on the lower row; the last row keeps its bottom margin.
 */
export function computeTranscriptSpacing(items: TranscriptItem[]): Map<string, RowSpacing> {
  const spacing = new Map<string, RowSpacing>();
  let previous: RowSpacing | null = null;
  for (let index = 0; index < items.length; index++) {
    const own = rowMargins(items[index]);
    spacing.set(items[index].key, {
      top: previous ? Math.max(previous.bottom, own.top) : own.top,
      bottom: index === items.length - 1 ? own.bottom : 0,
    });
    previous = own;
  }
  return spacing;
}

export interface TranscriptRowProps {
  item: TranscriptItem;
  agentTypeName?: string | null;
  /** Project root, so tool-use file paths render relative to it. */
  projectPath?: string | null;
  /** Chat-item keys currently expanded (tool groups / sub-agent groups). */
  expandedKeys: ReadonlySet<string>;
  onToggleExpanded: (key: string) => void;
  /** The focused find match, if any — highlights the row. */
  findActiveKey?: string | null;
  vibingMessage?: string;
  /** Interactive handlers — all optional; a read-only surface omits them. */
  onOptionClick?: (option: string) => void;
  onAskUserQuestionSubmit?: (payload: AskUserQuestionSubmitPayload) => void;
  onAskUserQuestionCancel?: (messageId: string) => void;
  onFork?: (message: MessageResponse) => void;
  documentActions?: DocumentLineActions;
  /** Message whose fork is loading the full history — its button spins. */
  forkingMessageId?: string | null;
  /** Turn-end copy text by message id (see `computeTranscriptTurns`). */
  turnCopyText?: ReadonlyMap<string, string>;
  /** Files each folded turn changed, by its reply's key (see `computeTurnFiles`). */
  turnFiles?: ReadonlyMap<string, EditedFileSummary[]>;
  /** Names for the setting-change lines, by agent; the catalog's if left out. */
  settingNames?: (agent: string | undefined) => SettingNames;
  /** The agent this chat is switching to, until it is up. */
  startingAgent?: string | null;
  /** This row's padding, from `computeTranscriptSpacing`. */
  spacing: RowSpacing | undefined;
  /**
   * Who opens each run of prompts, by message id (see `transcriptBylines`).
   * Only a session with more than one writer has any (collaboration §8.2).
   */
  bylines?: ReadonlyMap<string, PrincipalResponse>;
  /** It just landed at the end of a live transcript (see `useArrivedRows`). */
  arrived?: boolean;
}

// flow-root keeps any margin inside the row's measured box (see computeTranscriptSpacing).
const ROW_SHELL = 'max-w-4xl mx-auto px-6 flow-root';
// The line down the left of the rows an open fold shows, under the start of
// its "Worked for" label. The row's spacing goes inside it so it runs unbroken.
const FOLD_RAIL = 'ml-4 border-l border-border/70 flow-root';

function WorkFoldHeader({
  durationMs,
  expanded,
  onToggle,
}: {
  durationMs: number | null;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        if (!isTextSelectionClick(e)) onToggle();
      }}
      aria-expanded={expanded}
      className="flex w-fit max-w-full cursor-pointer items-center gap-1 px-4 py-0.5 text-left text-sm leading-relaxed tabular-nums text-muted-foreground transition-colors select-text hover:text-foreground"
    >
      {durationMs === null ? 'Worked' : `Worked for ${formatWorkDuration(durationMs)}`}
      <ChevronRight className={cn('h-3.5 w-3.5 shrink-0 transition-transform', expanded && 'rotate-90')} />
    </button>
  );
}

/** One Virtuoso row: separator, thinking, a fold header, a tool run, a sub-agent group, or a message. */
export function TranscriptRow({
  item,
  agentTypeName: sessionAgent,
  projectPath,
  expandedKeys,
  onToggleExpanded,
  findActiveKey = null,
  vibingMessage = 'Working',
  onOptionClick,
  onAskUserQuestionSubmit,
  onAskUserQuestionCancel,
  onFork,
  documentActions,
  forkingMessageId = null,
  turnCopyText,
  turnFiles,
  settingNames = settingNamesFor,
  startingAgent = null,
  spacing,
  bylines,
  arrived = false,
}: TranscriptRowProps) {
  // As it was when the row mounted, or the next arrival would cut this one short.
  const [arrives] = useState(arrived);
  const agentTypeName = agentNameFor(item, sessionAgent);
  const agentType = resolveAgentType(agentTypeName);
  const shellStyle = { paddingTop: spacing?.top, paddingBottom: spacing?.bottom };
  const inFold = 'inFold' in item && item.inFold === true;
  const shell = (content: ReactNode) =>
    inFold ? (
      <div className={cn(ROW_SHELL, arrives && 'motion-arrive')}>
        <div className={FOLD_RAIL} style={shellStyle}>
          {content}
        </div>
      </div>
    ) : (
      <div className={cn(ROW_SHELL, arrives && 'motion-arrive')} style={shellStyle}>
        {content}
      </div>
    );
  if (item.type === 'separator') return shell(<DateSeparator date={item.date} />);
  if (item.type === 'thinking') return shell(<ThinkingIndicator vibingMessage={vibingMessage} />);
  if (item.type === 'setting-change') {
    return shell(
      <SettingChangeLines
        change={item.change}
        agentIdOrName={agentTypeName}
        names={settingNames}
        starting={startingAgent !== null && item.change.to.agent === startingAgent}
      />,
    );
  }
  if (item.type === 'work-fold') {
    return shell(
      <WorkFoldHeader
        durationMs={item.durationMs}
        expanded={item.expanded}
        onToggle={() => onToggleExpanded(item.key)}
      />,
    );
  }
  if (item.type === 'agent-line') {
    return shell(
      <AgentLineRow
        messageId={item.key}
        line={item.line}
        documentActions={documentActions}
        isFindActive={findActiveKey === item.key}
      />,
    );
  }
  const groupShell = `rounded-xl px-4 py-0.5 flex-1 min-w-0 text-sm leading-relaxed font-mono ${
    findActiveKey === item.key ? 'find-active-message ring-2 ring-amber-400 dark:ring-amber-500' : ''
  }`;
  if (item.type === 'tool-group') {
    return shell(
      <div className="flex justify-start">
        <div className={groupShell}>
          <ToolUseGroup
            messages={item.messages}
            agentType={agentType}
            expanded={expandedKeys.has(item.key)}
            onToggle={() => onToggleExpanded(item.key)}
            projectPath={projectPath}
          />
        </div>
      </div>,
    );
  }
  if (item.type === 'subagent-group') {
    return shell(
      <div className="flex justify-start">
        <div className={groupShell}>
          <SubagentGroup
            messages={item.messages}
            subagentType={item.subagentType}
            description={item.description}
            expanded={expandedKeys.has(item.key)}
            onToggle={() => onToggleExpanded(item.key)}
            agentType={agentType}
            projectPath={projectPath}
            renderMessage={(message) => (
              <MessageItem
                message={message}
                onOptionClick={onOptionClick}
                onAskUserQuestionSubmit={onAskUserQuestionSubmit}
                onAskUserQuestionCancel={onAskUserQuestionCancel}
                agentTypeName={agentTypeName}
                projectPath={projectPath}
                compact
              />
            )}
          />
        </div>
      </div>,
    );
  }
  const files = turnFiles?.get(item.key);
  const fromSession = sessionMessageOf(item.message) !== null;
  return shell(
    <MessageItem
      message={item.message}
      onOptionClick={onOptionClick}
      onAskUserQuestionSubmit={onAskUserQuestionSubmit}
      onAskUserQuestionCancel={onAskUserQuestionCancel}
      onFork={onFork}
      forkBusy={forkingMessageId === item.message.id}
      turnCopyText={turnCopyText?.get(item.message.id)}
      turnFiles={files}
      turnFilesExpanded={files !== undefined && expandedKeys.has(turnFilesExpandedKey(item.key))}
      sessionMessageExpanded={fromSession && expandedKeys.has(sessionMessageKey(item.message.id))}
      onToggleExpanded={files || fromSession ? onToggleExpanded : undefined}
      agentTypeName={agentTypeName}
      projectPath={projectPath}
      byline={bylines?.get(item.message.id) ?? null}
    />,
  );
}

/**
 * The rows that just arrived, by key, for `TranscriptRow`'s `arrived`. The
 * stored copy of your own message doesn't count: it takes the place of the row
 * that was drawn the moment you sent it.
 */
export function useArrivedRows(items: readonly TranscriptItem[]): ReadonlySet<string> {
  const lastRef = useRef<{ items: readonly TranscriptItem[]; keys: string[]; arrived: ReadonlySet<string> } | null>(null);
  return useMemo(() => {
    const last = lastRef.current;
    if (last?.items === items) return last.arrived;
    const rows = items.filter((item) => item.type !== 'thinking');
    const stored = new Set(
      rows.flatMap((item) => {
        const sentHere =
          (item.type === 'message' && isUserMessage(item.message)) ||
          (item.type === 'setting-change' && item.sentWithMessage);
        return sentHere && !item.key.includes('optimistic-') ? [item.key] : [];
      }),
    );
    const keys = rows.map((item) => item.key);
    const arrived = new Set(arrivedKeys(last?.keys ?? [], keys).filter((key) => !stored.has(key)));
    lastRef.current = { items, keys, arrived };
    return arrived;
  }, [items]);
}

/** Expansion state for tool/sub-agent groups, held above Virtuoso since it recycles rows. */
export function useExpandedTranscriptKeys(): [Set<string>, (key: string) => void] {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggle = useCallback((key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  return [expanded, toggle];
}

/** Whether opening it leaves the clicked line where it is, even at the bottom
 *  of the chat, where a row that grows is otherwise followed down. */
export function opensUnderItsLine(key: string): boolean {
  return isTurnFoldKey(key) || isSessionMessageKey(key);
}

/**
 * The transcript's own view of the message list: drop user rows still sitting
 * in the queue (pending ones live in the owner's queue bar, cancelled ones were
 * unsent), but never a Stop, an answer or a changed setting whatever its
 * pending stamp says (`isActionRecord`), and order consumed-queued messages at their consumption
 * point.
 */
export function orderTranscriptMessages(messages: MessageResponse[]): MessageResponse[] {
  const visible = messages.filter((m) => {
    if (!USER_SENDER_TYPES.has(m.sender_type)) return true;
    const status = parseQueuePayload(m)?.status;
    if (status === 'cancelled') return false;
    if (isActionRecord(m.content || '') || isSettingControl(m)) return true;
    if (isPendingQueueStatus(status)) return false;
    return true;
  });
  return visible.sort((a, b) => {
    const ka = messageSortKey(a);
    const kb = messageSortKey(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

/** Always in the page, so it can fade both ways. */
export function JumpToLatestButton({
  shown,
  onClick,
  style,
}: {
  shown: boolean;
  onClick: () => void;
  style?: CSSProperties;
}) {
  return (
    <Button
      type="button"
      variant="secondary"
      size="icon"
      onClick={onClick}
      data-lane="center"
      inert={!shown}
      className={cn(
        'absolute bottom-6 left-1/2 -translate-x-1/2 h-9 w-9 rounded-full border border-border/70 shadow-lg bg-background text-foreground',
        !shown && 'scale-90 opacity-0',
      )}
      style={style}
      aria-label="Scroll to latest message"
    >
      <ArrowDown className="w-3 h-3" />
    </Button>
  );
}

/** The end of a chat: the word that says the agent is working, in a block that
 *  keeps its height without it, so the list never grows or shrinks when the
 *  agent starts or stops. */
export function ChatTail({ working }: { working: string | null }) {
  const [opensAtWork, setOpensAtWork] = useState(working !== null);
  if (opensAtWork && !working) setOpensAtWork(false);
  return (
    <div className="h-32 max-w-4xl mx-auto px-6" role="status">
      {working && (
        <div className={cn('px-4 pt-6 text-sm text-muted-foreground', !opensAtWork && 'motion-fade-in')}>
          <VibingText text={working} />
        </div>
      )}
    </div>
  );
}

interface ListContext {
  loadingOlder: boolean;
  /** For a transcript that ends as a chat does (`ChatTail`). */
  working?: string | null;
}

// Module-level: Virtuoso treats each entry as a component type, and an inline
// object would remount the header/footer on every render.
const LIST_COMPONENTS = {
  Header: ({ context }: { context?: ListContext }) =>
    context?.loadingOlder ? (
      <div className="flex items-center justify-center py-3 text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      </div>
    ) : (
      <div className="h-6" />
    ),
  Footer: ({ context }: { context?: ListContext }) =>
    context?.working === undefined ? <div className="h-24" /> : <ChatTail working={context.working} />,
};

// A large virtual index so prepended history can decrement it without ever
// going negative (the react-virtuoso "firstItemIndex" idiom).
const FIRST_ITEM_INDEX_BASE = 1_000_000;

function itemMessageIds(item: TranscriptItem): string[] {
  switch (item.type) {
    case 'message':
      return [item.message.id];
    case 'tool-group':
    case 'subagent-group':
      return item.messages.map((m) => m.id);
    default:
      return [];
  }
}

function firstMessageId(items: TranscriptItem[]): string | null {
  for (const item of items) {
    const ids = itemMessageIds(item);
    if (ids.length) return ids[0];
  }
  return null;
}

/** Row index of the item that carries `messageId`, or -1. */
function indexOfMessage(items: TranscriptItem[], messageId: string): number {
  return items.findIndex((item) => itemMessageIds(item).includes(messageId));
}

export interface SessionTranscriptProps {
  messages: MessageResponse[];
  agentTypeName?: string | null;
  /** The session's working directory, for relative tool paths; null on public surfaces. */
  projectPath?: string | null;
  /** Show the "working…" indicator at the tail (the session is mid-turn). */
  thinking?: boolean;
  /** Ends the list as the chat does, with this word while the agent works. */
  working?: string | null;
  /** Where the list opens: a document reads from the top, a live session from the tail. */
  startAt?: 'top' | 'bottom';
  /** Messages too few to fill the list sit at its bottom, as in the chat. */
  alignToBottom?: boolean;
  /** Older-history paging. `onLoadOlder` fires when the reader reaches the top. */
  hasOlder?: boolean;
  loadingOlder?: boolean;
  onLoadOlder?: () => void;
  /** Rendered when there is nothing to show yet. */
  empty?: ReactNode;
  className?: string;
}

/**
 * A read-only, virtualized transcript. Follows the tail while the reader is at
 * the bottom (a live share keeps streaming — §10.3) and offers a jump-to-latest
 * button once they scroll up.
 */
export function SessionTranscript({
  messages,
  agentTypeName,
  projectPath = null,
  thinking = false,
  working,
  startAt = 'top',
  alignToBottom = false,
  hasOlder = false,
  loadingOlder = false,
  onLoadOlder,
  empty,
  className,
}: SessionTranscriptProps) {
  const ordered = useMemo(() => orderTranscriptMessages(messages), [messages]);
  const grouped = useMemo(() => groupMessagesByDate(ordered), [ordered]);
  const transcript = useMemo(
    () => buildTranscriptItems(grouped, { agentTypeName, showThinking: thinking }),
    [grouped, agentTypeName, thinking],
  );
  const [expandedKeys, toggleExpanded] = useExpandedTranscriptKeys();
  const folds = useMemo(() => computeTurnFolds(transcript, { lastTurnLive: thinking }), [transcript, thinking]);
  const items = useMemo(() => applyTurnFolds(transcript, folds, expandedKeys), [transcript, folds, expandedKeys]);
  const turnFiles = useMemo(
    () =>
      computeTurnFiles(transcript, folds, (item) => itemAgentType(item, agentTypeName), {
        cwd: projectPath ?? null,
        homeDir: null,
      }),
    [transcript, folds, agentTypeName, projectPath],
  );
  // Over every row, folded or not: copying a turn copies all of its prose.
  const turnCopyText = useMemo(() => computeTranscriptTurns(transcript), [transcript]);
  const rowSpacing = useMemo(() => computeTranscriptSpacing(items), [items]);
  const arrivedRows = useArrivedRows(items);
  const virtuosoRef = useRef<VirtuosoHandle>(null);
  const [atBottom, setAtBottom] = useState(startAt === 'bottom');
  // The messages there were when the reader opened a row: until there are new
  // ones, the list stays where it is.
  const [heldFor, setHeldFor] = useState<MessageResponse[] | null>(null);
  const toggleRow = useCallback(
    (key: string) => {
      if (opensUnderItsLine(key)) setHeldFor(messages);
      toggleExpanded(key);
    },
    [messages, toggleExpanded],
  );

  // Keep scroll position stable when older rows are prepended: Virtuoso's
  // firstItemIndex must drop by exactly the number of new leading rows. The
  // anchor is the first *message* rather than the first row's key — a date
  // separator or a tool run is re-keyed by whichever message now leads it, so
  // a prepend that lands inside the same day (or the same run) would lose a
  // key-based anchor and jump.
  const [firstItemIndex, setFirstItemIndex] = useState(FIRST_ITEM_INDEX_BASE);
  const prevFirstMessageIdRef = useRef<string | null>(firstMessageId(items));
  useEffect(() => {
    const previous = prevFirstMessageIdRef.current;
    const current = firstMessageId(items);
    if (previous !== null && current !== null && previous !== current) {
      const oldIndex = indexOfMessage(items, previous);
      if (oldIndex > 0) setFirstItemIndex((idx) => idx - oldIndex);
    }
    prevFirstMessageIdRef.current = current;
  }, [items]);

  const context = useMemo<ListContext>(
    () => ({ loadingOlder: hasOlder || loadingOlder, working }),
    [hasOlder, loadingOlder, working],
  );
  const hasRows = hasTranscriptMessages(items);
  const scrollToBottom = useCallback(() => {
    virtuosoRef.current?.scrollToIndex({ index: 'LAST', align: 'end', behavior: 'smooth' });
  }, []);

  return (
    <FileLinkProvider cwd={projectPath} homeDir={null} openFile={null}>
      <div className={className ?? 'relative flex-1 min-h-0'}>
        {!hasRows ? (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
            {empty ?? 'No messages yet.'}
          </div>
        ) : (
          <Virtuoso
            ref={virtuosoRef}
            data={items}
            firstItemIndex={firstItemIndex}
            className="absolute inset-0 overscroll-none [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar]:h-2 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-corner]:bg-transparent [&::-webkit-scrollbar-thumb]:bg-(--scrollbar-thumb) [&::-webkit-scrollbar-thumb]:rounded-full"
            // Virtuoso hides the list until it has scrolled there. One message
            // is at the bottom without that.
            initialTopMostItemIndex={
              startAt === 'bottom' && !(alignToBottom && messages.length === 1)
                ? { index: Math.max(0, items.length - 1), align: 'end' }
                : 0
            }
            defaultItemHeight={120}
            alignToBottom={alignToBottom}
            followOutput={heldFor !== messages && ((isAtBottom) => (isAtBottom ? 'auto' : false))}
            atBottomThreshold={100}
            atBottomStateChange={setAtBottom}
            startReached={() => {
              if (hasOlder && !loadingOlder) onLoadOlder?.();
            }}
            increaseViewportBy={{ top: 1200, bottom: 800 }}
            computeItemKey={(_, item) => item.key}
            itemContent={(_, item) => (
              <TranscriptRow
                item={item}
                agentTypeName={agentTypeName}
                projectPath={projectPath}
                expandedKeys={expandedKeys}
                onToggleExpanded={toggleRow}
                turnCopyText={turnCopyText}
                turnFiles={turnFiles}
                spacing={rowSpacing.get(item.key)}
                arrived={arrivedRows.has(item.key)}
              />
            )}
            context={context}
            components={LIST_COMPONENTS}
          />
        )}
        <JumpToLatestButton shown={hasRows && !atBottom} onClick={scrollToBottom} />
      </div>
    </FileLinkProvider>
  );
}
