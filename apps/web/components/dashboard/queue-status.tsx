'use client';

import { useState } from 'react';
import { X, Loader2, MessageCircle, MessageSquareQuote, Paperclip, Undo2, Zap } from 'lucide-react';
import type { MessageResponse, PrincipalResponse } from '@/lib/backend-api';
import { principalDisplayName, principalFromResponse } from '@/lib/principals';
import { attachmentCountLabel } from '@/components/chat-attachments';
import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import { cancelQueuedMessage, steerQueuedMessage } from '@/lib/agent-instance-api';
import { cn } from '@/lib/utils';
import { parseUserMessage, userMessagePreview, type PickedPassage } from '@/lib/user-message-parts';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

/**
 * `queued` → waiting for the current turn to end. `steer` → the user pressed
 * Steer; the daemon is delivering it into the running turn and will settle it
 * to `consumed` (with `steered`) or back to `queued`. `consumed` / `cancelled`
 * are terminal.
 */
export type QueueMessageStatus = 'queued' | 'steer' | 'consumed' | 'cancelled';

export interface QueuePayload {
  status: QueueMessageStatus;
  /** Set on a `consumed` message the agent took mid-turn (a Steer). */
  steered?: boolean;
}

/**
 * Parse `message.message_metadata.queue` — set by the backend when a user
 * message arrives while the agent is busy (D1). Mirrors
 * `parseAskUserQuestionPayload` in `ask-user-question-panel.tsx`. Only USER
 * messages carry this; callers are responsible for that check. Returns null
 * when the metadata is absent or malformed.
 */
export function parseQueuePayload(message: MessageResponse): QueuePayload | null {
  const metadata = message.message_metadata as Record<string, unknown> | null | undefined;
  const queueRaw = metadata?.queue as Record<string, unknown> | undefined;
  if (!queueRaw || typeof queueRaw !== 'object') {
    return null;
  }
  const status = queueRaw.status;
  if (status !== 'queued' && status !== 'steer' && status !== 'consumed' && status !== 'cancelled') {
    return null;
  }
  return queueRaw.steered === true ? { status, steered: true } : { status };
}

/** A message still living in the queue bar: waiting, or being steered. */
export function isPendingQueueStatus(status: QueueMessageStatus | undefined): boolean {
  return status === 'queued' || status === 'steer';
}

/**
 * The newest `created_at` among user messages the agent took off the queue
 * in order. The queue drains oldest first, so every message queued before
 * this point was taken too, and one still showing `queued` there only lost
 * its `consumed` patch (the session page's FIFO self-heal). Null when no
 * message proves that yet.
 *
 * A steered message doesn't count. Steer takes one message out of turn, into
 * the running turn, while the ones queued ahead of it keep waiting for the
 * turn to end. Counting it would push those out of the queue bar into the
 * transcript as if they had been sent.
 */
export function queueDrainedBefore(
  messages: readonly MessageResponse[],
  isUserMessage: (message: MessageResponse) => boolean,
): string | null {
  let newest: string | null = null;
  for (const m of messages) {
    if (!isUserMessage(m) || !m.created_at) continue;
    const queue = parseQueuePayload(m);
    if (queue?.status !== 'consumed' || queue.steered) continue;
    if (newest === null || m.created_at > newest) newest = m.created_at;
  }
  return newest;
}

export interface QueuedMessageItem {
  id: string;
  text: string;
  attachmentCount?: number;
  /** Optimistic row whose real backend id hasn't echoed back yet. Cancel and
   *  retrieve both call the backend by id, so they're disabled until the echo
   *  swaps in the real id (a sub-second round-trip). */
  pending?: boolean;
  /** `queue.status === 'steer'`: the daemon is delivering this message into
   *  the running turn. Rendered with a steering indicator; actions disabled. */
  steering?: boolean;
  /** Who queued it — set only in a session more than one person writes in. */
  author?: PrincipalResponse | null;
  fromSessionTitle?: string | null;
  /** The agent it is for, when that is not the one running. */
  forAgent?: { id: string; label: string } | null;
}

/** Face and name ahead of a queued message's text, inline so it wraps with it. */
function QueuedAuthor({ person }: { person: PrincipalResponse }) {
  const principal = principalFromResponse(person) ?? { type: 'user' as const };
  return (
    <>
      <PrincipalAvatar principal={principal} size="xs" className="mr-1 inline-flex align-middle" />
      <span className="text-muted-foreground">{principalDisplayName(principal)}: </span>
    </>
  );
}

/** Styled after the composer's chip. A quote with a comment is cut short to
 *  leave the comment room in the row's two lines. */
function QueuedPassage({ quote, comment }: PickedPassage) {
  return (
    <span className="mr-2">
      <MessageSquareQuote className="mr-1 inline size-3.5 align-[-3px] text-muted-foreground" aria-hidden />
      {comment ? (
        <>
          <span className="inline-block max-w-[24ch] truncate align-bottom">{quote}</span>
          <span className="mx-1.5 inline-block h-3 w-px align-[-2px] bg-muted-foreground/40" aria-hidden />
          <span className="sr-only">Comment: </span>
          {comment}
        </>
      ) : (
        <span className="whitespace-normal">{quote}</span>
      )}
    </span>
  );
}

/**
 * One not-yet-sent message in the queue stack. Owns only its cancel-in-flight
 * (spinner/disabled) state — it never optimistically drops itself. On success
 * the WS `message-update` patch flips the message off `queued`, and the parent
 * page re-derives the list without it.
 */
function QueuedMessageRow({
  instanceId,
  id,
  text,
  attachmentCount = 0,
  pending,
  steering,
  author,
  fromSessionTitle,
  forAgent,
  canSteer,
  onRetrieve,
}: {
  instanceId: string;
  id: string;
  text: string;
  attachmentCount?: number;
  pending?: boolean;
  steering?: boolean;
  author?: PrincipalResponse | null;
  fromSessionTitle?: string | null;
  forAgent?: QueuedMessageItem['forAgent'];
  canSteer?: boolean;
  onRetrieve?: (text: string, id: string) => void;
}) {
  const [isCancelling, setIsCancelling] = useState(false);
  const [isSteering, setIsSteering] = useState(false);
  // Until the real id echoes back, every action would hit the backend with the
  // optimistic id (a 404). Block them for that sub-second window. A message
  // already being steered is out of the user's hands too: the daemon settles
  // it (consumed, or back to queued) within a round-trip.
  const actionsDisabled = isCancelling || isSteering || !!pending || !!steering;

  // "Steer" = deliver into the running turn now, at the agent's next safe
  // boundary, instead of after the turn ends. The request only flips the
  // row's status; the WS patch to `steer` swaps this row into its steering
  // look, and the daemon's `consumed` patch removes it.
  const handleSteer = async () => {
    if (actionsDisabled) return;
    setIsSteering(true);
    try {
      const { steered } = await steerQueuedMessage(instanceId, id);
      // Not steered = no longer plainly queued (already picked up or removed);
      // the WS patch for that state re-derives the row, so just unlock.
      if (!steered) setIsSteering(false);
    } catch (err) {
      console.error('Failed to steer queued message:', err);
      setIsSteering(false);
    }
  };

  const handleRemove = async () => {
    if (actionsDisabled) return;
    setIsCancelling(true);
    try {
      await cancelQueuedMessage(instanceId, id);
    } catch (err) {
      console.error('Failed to cancel queued message:', err);
      setIsCancelling(false);
      // Leave the spinner up on success; the WS patch removes this row.
    }
  };

  // "Retrieve" = unsend + edit: drop the text back into the composer, then
  // remove it from the queue so it isn't also sent when the turn drains. The
  // composer is populated first (optimistically) so the user keeps the text
  // even if the unsend request is slow or fails.
  const handleRetrieve = async () => {
    if (actionsDisabled) return;
    onRetrieve?.(text, id);
    setIsCancelling(true);
    try {
      await cancelQueuedMessage(instanceId, id);
    } catch (err) {
      console.error('Failed to retrieve queued message:', err);
      setIsCancelling(false);
    }
  };

  const showSteering = !!steering || isSteering;
  const typed = userMessagePreview(text);
  const { passages } = parseUserMessage(text);

  return (
    // The optimistic row only: its stored twin takes its place a moment later.
    <div className={cn('group flex items-start gap-2 px-1 py-1', pending && 'motion-swap-in')}>
      <span className="flex-1 min-w-0 text-xs leading-5 text-muted-foreground/80 whitespace-pre-wrap break-words line-clamp-2">
        {author && <QueuedAuthor person={author} />}
        {fromSessionTitle && (
          <>
            <MessageCircle className="mr-1 inline size-3.5 align-[-2px] text-muted-foreground" aria-hidden />
            <span className="text-muted-foreground">{fromSessionTitle}: </span>
          </>
        )}
        {typed}
        {typed && passages.length > 0 && ' '}
        {passages.map((passage, i) => (
          <QueuedPassage key={i} {...passage} />
        ))}
        {!typed && passages.length === 0 && attachmentCount > 0 && (
          <>
            <Paperclip className="mr-1 inline size-3.5 align-[-3px] text-muted-foreground" aria-hidden />
            {attachmentCountLabel(attachmentCount)}
          </>
        )}
      </span>
      {forAgent && (
        <span className="mt-0.5 flex h-[18px] shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground/70">
          <AgentTypeIcon agentTypeName={forAgent.id} size={12} whiteForOpenAI />
          {forAgent.label}
        </span>
      )}
      {showSteering && (
        <span
          className="mt-0.5 inline-flex shrink-0 items-center justify-center p-0.5 text-muted-foreground/60"
          aria-label="Steering into the current turn"
        >
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        </span>
      )}
      {canSteer && !showSteering && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={handleSteer}
              disabled={actionsDisabled}
              aria-label="Steer: send into the current turn now"
              className={cn(
                'mt-0.5 inline-flex shrink-0 items-center justify-center rounded-full p-0.5 text-muted-foreground/60',
                'hover:bg-foreground/[0.06] dark:hover:bg-foreground/10 hover:text-foreground disabled:opacity-50 disabled:pointer-events-none',
              )}
            >
              <Zap className="h-3.5 w-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="center">
            Steer — send into the current turn now
          </TooltipContent>
        </Tooltip>
      )}
      {onRetrieve && !showSteering && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={handleRetrieve}
              disabled={actionsDisabled}
              aria-label="Bring queued message back to input"
              className={cn(
                'mt-0.5 inline-flex shrink-0 items-center justify-center rounded-full p-0.5 text-muted-foreground/60',
                'hover:bg-foreground/[0.06] dark:hover:bg-foreground/10 hover:text-foreground disabled:opacity-50 disabled:pointer-events-none',
              )}
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="center">
            Edit in input
          </TooltipContent>
        </Tooltip>
      )}
      {!showSteering && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={handleRemove}
              disabled={actionsDisabled}
              aria-label="Remove queued message"
              className={cn(
                'mt-0.5 inline-flex shrink-0 items-center justify-center rounded-full p-0.5 text-muted-foreground/60',
                'hover:bg-foreground/[0.06] dark:hover:bg-foreground/10 hover:text-foreground disabled:opacity-50 disabled:pointer-events-none',
              )}
            >
              {isCancelling ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />}
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="center">
            Remove from queue
          </TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}

/**
 * Stack of queued (not-yet-sent) user messages, rendered attached to the top
 * of the chat input: rounded top corners, square bottom, so it reads as one
 * piece with the input below. Oldest is at the top, newest at the bottom —
 * the order the agent will consume them. Callers pass `items` already ordered
 * oldest → newest and pre-formatted for display.
 */
export function QueuedMessagesBar({
  instanceId,
  items,
  canSteer,
  onRetrieve,
}: {
  instanceId: string;
  items: QueuedMessageItem[];
  /** The session's agent can take a message mid-turn (catalog
   *  `supports_steer`); shows the per-row Steer button. */
  canSteer?: boolean;
  onRetrieve?: (text: string, id: string) => void;
}) {
  if (items.length === 0) return null;

  return (
    <div className="mx-auto w-[90%] rounded-t-3xl bg-menu px-3 pt-2 pb-1.5 border-b border-menu-border">
      <TooltipProvider delayDuration={300}>
        <div className="custom-scrollbar flex max-h-40 flex-col gap-1 overflow-y-auto">
          {items.map((item) => (
            <QueuedMessageRow
              key={item.id}
              instanceId={instanceId}
              id={item.id}
              text={item.text}
              attachmentCount={item.attachmentCount}
              pending={item.pending}
              steering={item.steering}
              author={item.author}
              fromSessionTitle={item.fromSessionTitle}
              forAgent={item.forAgent}
              canSteer={canSteer && !item.forAgent}
              onRetrieve={item.fromSessionTitle ? undefined : onRetrieve}
            />
          ))}
        </div>
      </TooltipProvider>
    </div>
  );
}
