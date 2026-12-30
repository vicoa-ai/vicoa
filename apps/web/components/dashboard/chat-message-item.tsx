'use client';

import { memo, useState } from 'react';
import type { MessageResponse, PrincipalResponse } from '@/lib/backend-api';
import { MessageByline } from '@/components/dashboard/session-participants';
import { SignInButton } from '@/components/dashboard/chat-sign-in';
import { MessageMarkdown } from '@/components/ui/message-markdown';
import { extractMessageOptions, formatTaskNotifications } from '@/components/ui/message-markdown-utils';
import { hasAnsiCodes, parseAnsiToHtml } from '@/components/ui/ansi-render';
import { ToolUseLine, isToolUseContent } from '@/components/dashboard/tool-use-display';
import { AskUserQuestionPanel, type AskUserQuestionSubmitPayload, parseAskUserQuestionPayload } from '@/components/dashboard/ask-user-question-panel';
import { ChatAttachments, extractChatAttachments } from '@/components/chat-attachments';
import { StandaloneThinkingCard, parseThinkingPayload } from '@/components/dashboard/thinking-card';
import { CollapsibleUserMessage } from '@/components/dashboard/collapsible-user-message';
import { UserMessageBody } from '@/components/dashboard/user-message-body';
import { MessageActions } from '@/components/dashboard/message-actions';
import { turnFilesExpandedKey } from '@/components/dashboard/turn-files';
import { TurnFilesLine } from '@/components/dashboard/turn-files-line';
import type { EditedFileSummary } from '@/components/dashboard/tool-use-parsing';
import { stripPermissionModeCommandTokens } from '@/lib/session-control-messages';
import { userMessageSearchText, withoutReferenceDetails } from '@/lib/user-message-parts';
import { isTextSelectionClick } from '@/lib/text-selection';
import { useChanged } from '@/lib/hooks/use-changed';
import { CONTROL_COMMAND_JSON_REGEX, isControlEnvelope } from '@/lib/control-messages';
import { useFindHighlight } from '@/components/dashboard/chat-find-context';
import { splitInlineReasoning } from '@/lib/inline-reasoning';
import { SessionMessageRow } from '@/components/dashboard/session-message';
import { ReportHeader } from '@/components/dashboard/agent-lines';
import { agentReportOf } from '@/lib/agent-chat-messages';
import { asksToSignIn } from '@/lib/agent-sign-in';
import { sessionMessageKey, sessionMessageOf } from '@/lib/session-messages';

export type UiAgentType = 'claude' | 'codex' | 'opencode';

const USER_SENDER_TYPES = new Set(['user', 'human', 'USER', 'HUMAN']);

/**
 * The text of a message, after the same stripping/formatting MessageItem
 * applies.
 */
export function getMessageVisibleText(message: MessageResponse): string {
  const fromSession = sessionMessageOf(message);
  if (fromSession) return fromSession.body;
  const { content } = extractMessageOptions(message.content);
  if (USER_SENDER_TYPES.has(message.sender_type)) {
    return formatTaskNotifications(stripPermissionModeCommandTokens(content) || content);
  }
  const text = agentText(content);
  // Inline reasoning (`<mm:think>…`) is not part of the reply: it renders as
  // its own Thinking card (see getInlineReasoning). A row that is nothing but
  // reasoning keeps its text — it renders as a thinking row.
  return splitInlineReasoning(text)?.answer || text;
}

/** Shared by the match set and the row's highlight, so the two stay in lockstep. */
export function getMessageFindText(message: MessageResponse): string {
  const text = getMessageVisibleText(message);
  return USER_SENDER_TYPES.has(message.sender_type) ? userMessageSearchText(text) : text;
}

function agentText(content: string): string {
  return isControlEnvelope(content)
    ? content.replace(CONTROL_COMMAND_JSON_REGEX, '').trim() || content
    : content;
}

/**
 * The inline reasoning of an agent reply that also has an answer, or null.
 * Rows stored before the daemon split `<mm:think>…</mm:think>` off into a
 * thinking row of their own carry both; MessageItem draws the reasoning as a
 * Thinking card above the answer. (A row that is *only* reasoning is a
 * thinking row already — `parseThinkingPayload`.)
 */
export function getInlineReasoning(message: MessageResponse): string | null {
  if (USER_SENDER_TYPES.has(message.sender_type)) return null;
  const split = splitInlineReasoning(agentText(extractMessageOptions(message.content).content));
  return split && split.reasoning && split.answer ? split.reasoning : null;
}

/** Fallback for a tool message rendered outside a tool-group chat item —
    local expansion state is fine here (not a virtualized group row). */
function StandaloneToolUse({
  content,
  agentType,
  projectPath,
}: {
  content: string;
  agentType: UiAgentType;
  projectPath?: string | null;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <ToolUseLine
      content={content}
      agentType={agentType}
      expanded={expanded}
      onToggle={() => setExpanded((current) => !current)}
      projectPath={projectPath}
    />
  );
}

export function resolveAgentType(agentTypeName?: string): UiAgentType {
  const normalized = (agentTypeName ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (normalized.includes('opencode')) {
    return 'opencode';
  }
  if (normalized.includes('codex')) {
    return 'codex';
  }
  return 'claude';
}

export const MessageItem = memo(function MessageItem({ message, onOptionClick, onAskUserQuestionSubmit, onAskUserQuestionCancel, onFork, forkBusy = false, turnCopyText, turnFiles, turnFilesExpanded = false, sessionMessageExpanded = false, onToggleExpanded, agentTypeName, projectPath, compact = false, byline = null }: {
  message: MessageResponse;
  onOptionClick?: (option: string) => void;
  onAskUserQuestionSubmit?: (payload: AskUserQuestionSubmitPayload) => void;
  onAskUserQuestionCancel?: (messageId: string) => void;
  // Start a new session seeded with the transcript up to this agent message.
  // Absent on user rows and on sub-agent children (they aren't fork points).
  onFork?: (message: MessageResponse) => void;
  // True while a fork from this message is loading the session's full history.
  forkBusy?: boolean;
  // Set only on the message that ENDS an agent turn, to the whole turn's prose
  // (see lib/agent-turns.ts). Its presence is what gives an agent message a
  // hover footer at all — mid-turn messages get none, so a run of agent
  // messages stays as tight as it was before the footer existed.
  turnCopyText?: string;
  turnFiles?: EditedFileSummary[];
  turnFilesExpanded?: boolean;
  sessionMessageExpanded?: boolean;
  onToggleExpanded?: (key: string) => void;
  agentTypeName?: string;
  /** Project root, so tool-use file paths render relative to it. */
  projectPath?: string | null;
  // Sub-agent children render inside SubagentGroup's already-indented,
  // space-y-1 container. Drop the top-level chat-bubble chrome (bubble
  // padding/shadow) so the rows sit as tight as a tool-group's lines instead
  // of stacking py-2 into a big gap between each.
  compact?: boolean;
  // Who wrote this user message, when it opens a run of prompts by one
  // person in a session more than one person writes in (collaboration §8.2).
  // Null everywhere else, so a solo session renders exactly as it always has.
  byline?: PrincipalResponse | null;
}) {
  // More robust user detection - check for various possible user sender types
  const isUser = message.sender_type === 'user' ||
                 message.sender_type === 'human' ||
                 message.sender_type === 'USER' ||
                 message.sender_type === 'HUMAN';

  const agentType = resolveAgentType(agentTypeName);
  const askUserQuestion = parseAskUserQuestionPayload(message);
  const attachments = extractChatAttachments(message.message_metadata);

  const { options } = extractMessageOptions(message.content);

  const userVisibleContent = getMessageVisibleText(message);

  // Find-in-conversation: the active term (or '') + whether this row is the
  // focused match. Consuming context re-renders this (memoized) row on every
  // keystroke, but MessageMarkdown only re-parses when it actually matches —
  // non-matches keep `highlightQuery` undefined, so their memo holds.
  const { query: findQuery, activeKey } = useFindHighlight();
  const findHit = !!findQuery && getMessageFindText(message).toLowerCase().includes(findQuery.toLowerCase());
  const isFindActive = findHit && activeKey === message.id;
  const turnFilesArrive = useChanged(turnFiles !== undefined);

  const fromSession = sessionMessageOf(message);
  if (fromSession) {
    return (
      <SessionMessageRow
        message={fromSession}
        createdAt={message.created_at}
        agentType={agentType}
        expanded={sessionMessageExpanded}
        onToggle={() => onToggleExpanded?.(sessionMessageKey(message.id))}
        findQuery={findHit ? findQuery : undefined}
        isFindActive={isFindActive}
      />
    );
  }

  const hasAnsi = isUser && hasAnsiCodes(userVisibleContent);

  // Model reasoning (Claude ThinkingBlock / Codex reasoning) renders as a
  // collapsed "Thinking" card instead of a plain agent bubble — same wrapper
  // chrome as a tool-group line, works both top-level and (compact) nested in
  // a SubagentGroup. Detected via message_metadata.thinking; agent-only.
  const thinking = !isUser ? parseThinkingPayload(message) : null;
  if (thinking) {
    return (
      <div className="flex justify-start">
        <div
          className={`rounded-xl px-4 py-0.5 flex-1 min-w-0 text-sm leading-relaxed font-mono ${
            isFindActive ? 'find-active-message ring-2 ring-amber-400 dark:ring-amber-500' : ''
          }`}
        >
          <StandaloneThinkingCard content={userVisibleContent} agentType={agentType} />
        </div>
      </div>
    );
  }

  const report = isUser ? null : agentReportOf(message);
  const inlineReasoning = !isUser ? getInlineReasoning(message) : null;

  // Agent messages are flat (no bg / border / shadow) so they read as plain
  // prose; only the user bubble carries a (reduced) fill + hairline border.
  const bubbleShell = `rounded-xl ${compact && !isUser ? '' : 'px-4 py-2'} ${
    isUser
      ? 'bg-user-bubble border border-border text-foreground rounded-tr-sm shadow-sm'
      : 'text-foreground rounded-tl-sm'
  }`;
  const hasTextBody =
    !isUser || attachments.length === 0 ||
    !!userVisibleContent.trim() || !!askUserQuestion || options.length > 0;

  // Tool-use fallback rows are their own affordance (expand/collapse) and
  // carry no prose worth copying or forking from. Every user message gets a
  // footer; an agent message only gets one when it ends a turn.
  const isToolRow = !isUser && isToolUseContent(userVisibleContent);
  const showActions = !compact && !isToolRow && (isUser || turnCopyText !== undefined);

  return (
    <div
      className={`group/message flex gap-3 ${isUser ? 'justify-end' : 'justify-start'}`}
    >
      <div className={`flex gap-3 ${isUser ? 'max-w-[85%] flex-row-reverse' : 'flex-row w-full'}`}>
        {/* <div className={`w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0 ${
          isUser ? 'bg-blue-100 dark:bg-blue-900' : requiresAction ? 'bg-muted' : 'bg-muted'
        }`}>
          {isUser ? (
            <User className="w-5 h-5 text-blue-600 dark:text-blue-400" />
          ) : requiresAction ? (
            <Bot className="w-5 h-5 text-muted-foreground" />
          ) : (
            <Bot className="w-5 h-5 text-muted-foreground" />
          )}
        </div> */}
        <div className={`flex min-w-0 flex-1 flex-col gap-1.5 ${isUser ? 'items-end' : 'items-stretch'}`}>
          {isUser && byline && <MessageByline person={byline} />}
          {inlineReasoning && (
            <div className={`${compact ? '' : 'px-4'} py-0.5 text-sm leading-relaxed font-mono`}>
              <StandaloneThinkingCard content={inlineReasoning} agentType={agentType} />
            </div>
          )}
          {attachments.length > 0 && <ChatAttachments attachments={attachments} />}
          {hasTextBody && (
            <div
              className={`${bubbleShell} w-full min-w-0 ${
                isFindActive ? 'find-active-message ring-2 ring-amber-400 dark:ring-amber-500' : ''
              }`}
            >
              <div className="text-sm leading-relaxed font-mono">
                {report && <ReportHeader report={report} />}
                {isUser ? (
                  <CollapsibleUserMessage>
                    {hasAnsi ? (
                      <div className="whitespace-pre-wrap break-words overflow-wrap-anywhere">
                        {parseAnsiToHtml(withoutReferenceDetails(userVisibleContent))}
                      </div>
                    ) : (
                      <UserMessageBody text={userVisibleContent} findQuery={findHit ? findQuery : ''} />
                    )}
                  </CollapsibleUserMessage>
                ) : isToolUseContent(userVisibleContent) ? (
                  // Normally tool messages are grouped into 'tool-group' chat
                  // items before they reach MessageItem; this is the fallback
                  // (ToolUseLine renders plain markdown if parsing fails).
                  <StandaloneToolUse content={userVisibleContent} agentType={agentType} projectPath={projectPath} />
                ) : (
                  <div className="markdown-content">
                    <MessageMarkdown agentType={agentType} highlightQuery={findHit ? findQuery : undefined}>
                      {userVisibleContent}
                    </MessageMarkdown>
                  </div>
                )}
              </div>

              {askUserQuestion && (
                <AskUserQuestionPanel
                  message={message}
                  onSubmit={onAskUserQuestionSubmit}
                  onCancel={onAskUserQuestionCancel}
                />
              )}

              {/* Render clickable options */}
              {!askUserQuestion && options.length > 0 && (
                <div className="mt-3 space-y-2">
                  <div className="text-xs font-medium text-muted-foreground mb-2 font-mono">Choose an option:</div>
                  {options.map((option, index) => (
                    <button
                      key={index}
                      // Selectable so a long option can be copied; a
                      // drag-select must not send it (lib/text-selection.ts).
                      onClick={(e) => {
                        if (!isTextSelectionClick(e)) onOptionClick?.(option);
                      }}
                      className="group block w-full text-left px-3 py-2 text-xs bg-card border-2 border-border/50 rounded-lg cursor-pointer hover:border-muted-foreground/40 hover:bg-muted hover:shadow-sm transition-colors duration-150 focus:outline-none focus:ring-1 select-text"
                    >
                      <span className="font-medium text-muted-foreground font-mono text-xs group-hover:text-foreground transition-colors duration-150">{index + 1}.</span>{' '}
                      <span className="text-foreground font-mono text-xs">{option}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {asksToSignIn(message) && <SignInButton messageId={message.id} />}
          {turnFiles && (
            <TurnFilesLine
              files={turnFiles}
              arrives={turnFilesArrive}
              expanded={turnFilesExpanded}
              onToggle={() => onToggleExpanded?.(turnFilesExpandedKey(message.id))}
              agentType={agentType}
              projectPath={projectPath}
            />
          )}
          {showActions && (
            <MessageActions
              timestamp={message.created_at}
              text={turnCopyText ?? (isUser ? withoutReferenceDetails(userVisibleContent) : userVisibleContent)}
              onFork={!isUser && onFork ? () => onFork(message) : undefined}
              forkBusy={forkBusy}
              align={isUser ? 'right' : 'left'}
            />
          )}
        </div>
      </div>
    </div>
  );
});

// Date separator component
export const DateSeparator = memo(function DateSeparator({ date }: { date: string }) {
  return (
    <div className="flex items-center justify-center">
      <div className="text-xs font-medium text-muted-foreground px-3 py-1 bg-muted rounded-full">
        {date}
      </div>
    </div>
  );
});

// The wavy "vibing" word: every character blinks on a staggered wave.
// Inline (a span), so a caller decides where it lives — the read-only
// transcript's tail row (ThinkingIndicator) or the session page's fixed
// status slot above the composer.
export const VibingText = memo(function VibingText({ text }: { text: string }) {
  return (
    <span className="vibing-text font-mono">
      <style>{`
        @keyframes blink-wave {
          0% { opacity: 0.3; }
          50% { opacity: 0.8; }
          100% { opacity: 0.3; }
        }
        .vibing-text span {
          display: inline-block;
          animation: blink-wave 6s ease-in-out infinite;
        }
      `}</style>
      {text.split('').map((char, index) => (
        <span key={index} style={{ animationDelay: `${index * 0.15}s` }}>
          {char}
        </span>
      ))}
    </span>
  );
});

// "Agent is thinking" indicator as a transcript row (used by the read-only
// SessionTranscript). The live session page renders VibingText in a fixed
// slot instead, so the list doesn't shift when the indicator comes and goes.
export const ThinkingIndicator = memo(function ThinkingIndicator({ vibingMessage }: { vibingMessage: string }) {
  return (
    <div className="flex gap-3 justify-start">
      <div className="flex gap-3 w-full">
        <div className="rounded-xl px-4 py-3 text-foreground rounded-tl-sm">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <VibingText text={vibingMessage} />
          </div>
        </div>
      </div>
    </div>
  );
});

// Vibing messages for the thinking indicator
const vibingMessages = ["Accomplishing", "Actioning", "Actualizing", "Architecting", "Baking", "Beaming", "Beboppin'", "Befuddling", "Billowing", "Blanching", "Bloviating", "Boogieing", "Boondoggling", "Booping", "Bootstrapping", "Brewing", "Bunning", "Burrowing", "Calculating", "Canoodling", "Caramelizing", "Cascading", "Catapulting", "Cerebrating", "Channeling", "Channelling", "Choreographing", "Churning", "Clauding", "Coalescing", "Cogitating", "Combobulating", "Composing", "Computing", "Concocting", "Considering", "Contemplating", "Cooking", "Crafting", "Creating", "Crunching", "Crystallizing", "Cultivating", "Deciphering", "Deliberating", "Determining", "Dilly-dallying", "Discombobulating", "Doing", "Doodling", "Drizzling", "Ebbing", "Effecting", "Elucidating", "Embellishing", "Enchanting", "Envisioning", "Evaporating", "Fermenting", "Fiddle-faddling", "Finagling", "Flambéing", "Flibbertigibbeting", "Flowing", "Flummoxing", "Fluttering", "Forging", "Forming", "Frolicking", "Frosting", "Gallivanting", "Galloping", "Garnishing", "Generating", "Gesticulating", "Germinating", "Gitifying", "Grooving", "Gusting", "Harmonizing", "Hashing", "Hatching", "Herding", "Honking", "Hullaballooing", "Hyperspacing", "Ideating", "Imagining", "Improvising", "Incubating", "Inferring", "Infusing", "Ionizing", "Jitterbugging", "Julienning", "Kneading", "Leavening", "Levitating", "Lollygagging", "Manifesting", "Marinating", "Meandering", "Metamorphosing", "Misting", "Moonwalking", "Moseying", "Mulling", "Mustering", "Musing", "Nebulizing", "Nesting", "Newspapering", "Noodling", "Nucleating", "Orbiting", "Orchestrating", "Osmosing", "Perambulating", "Percolating", "Perusing", "Philosophising", "Photosynthesizing", "Pollinating", "Pondering", "Pontificating", "Pouncing", "Precipitating", "Prestidigitating", "Processing", "Proofing", "Propagating", "Puttering", "Puzzling", "Quantumizing", "Razzle-dazzling", "Razzmatazzing", "Recombobulating", "Reticulating", "Roosting", "Ruminating", "Sautéing", "Scampering", "Schlepping", "Scurrying", "Seasoning", "Shenaniganing", "Shimmying", "Simmering", "Skedaddling", "Sketching", "Slithering", "Smooshing", "Sock-hopping", "Spelunking", "Spinning", "Sprouting", "Stewing", "Sublimating", "Swirling", "Swooping", "Symbioting", "Synthesizing", "Tempering", "Thinking", "Thundering", "Tinkering", "Tomfoolering", "Topsy-turvying", "Transfiguring", "Transmuting", "Twisting", "Undulating", "Unfurling", "Unravelling", "Vibing", "Waddling", "Wandering", "Warping", "Whatchamacalliting", "Whirlpooling", "Whirring", "Whisking", "Wibbling", "Working", "Wrangling", "Zesting", "Zigzagging"];

/** The word for an agent at work on a message: the same one wherever that
 *  message is the last. */
export function vibingWord(message: string): string {
  const sum = Array.from(message).reduce((total, char) => (total * 31 + (char.codePointAt(0) ?? 0)) % 1_000_003, 7);
  const word = vibingMessages[sum % vibingMessages.length];
  return `${word.charAt(0).toUpperCase()}${word.slice(1).toLowerCase()}…`;
}
