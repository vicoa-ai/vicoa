'use client';

// The task-detail timeline: comments, generated activity and agent sessions in
// one chronological stream.
//
// Three rules hold the whole thing together, and they are the reason it does
// not look like a chat log:
//
// 1. ONE COLUMN. Every row — comment, activity line, session card — puts its
//    leading glyph at the same x and uses the same avatar size. Cards carry a
//    real border and bare rows a transparent one so a 1px edge can't knock the
//    column out of true.
// 2. ONE SURFACE PER THREAD. A root, its replies and the box you answer in
//    share a single card with dividers between them, rather than each comment
//    getting its own floating bubble. The thread is the object; the card is its
//    edge. (Before threads existed this grouped *runs* of comments instead —
//    once a comment can be answered, the run is no longer the real unit.)
// 3. SESSIONS ABSORB THEIR OWN NOISE. A session's status hops (in_progress →
//    done → in_review) are real activity rows, but they are folded into that
//    session's card via `details.agent_instance_id` instead of being listed
//    three times in the stream. Without this the timeline of a task that ran
//    three sessions is nine automated lines and no content.
// 4. A THREAD SITS WHERE IT STARTED, AND NEVER BRANCHES — SO IT NEVER INDENTS.
//    Replies are one level deep (the server guarantees it): under a root they
//    are a single ordered chain, never a tree. That is exactly why they are NOT
//    indented — an indent encodes depth, and there is no second level for it to
//    distinguish. The card's edge and the reply box at its foot already say
//    "one conversation", so rule 1 holds with no exception. The thread is placed
//    at its ROOT's timestamp, so an answer written a day later appears next to
//    the thing it answers rather than stranded at the bottom of the page.
// 5. THE REPLY BOX IS ALWAYS THERE. Every thread ends in a quiet "Leave a
//    reply…" row — click and type. A hover-revealed or click-to-open affordance
//    costs a click to discover that it exists, and this page is also a phone
//    browser, where hover does not exist at all.
//
// Selecting text in a thread opens the chat transcript's selection menu, with
// "Add to reply": the passage becomes an annotation in that thread's reply
// box, the comment typed on it is optional, and ⌘⏎ posts the reply at once.
// The menu is scoped to the one card, so a selection running across two
// threads (which no single reply could answer) offers nothing.
//
// Your own comments carry a ⋯ menu (Edit, Delete) at the end of their byline.
// Unlike the reply box it IS hover-revealed: it is a rare action on your own
// words, and a ⋯ on every one of your comments is a column of noise. On a touch
// screen, where nothing hovers, it simply stays visible.

import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { ChevronDown, ExternalLink, MoreHorizontal, Pencil, SmilePlus, Trash2 } from 'lucide-react';
import Link from 'next/link';

import { Arrival } from '@/components/ui/arrival';
import { Collapse } from '@/components/ui/collapse';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import { RollingNumber } from '@/components/ui/rolling-number';
import { MessageMarkdown } from '@/components/ui/message-markdown';
import { SessionAgentIcon } from '@/components/dashboard/agent-type-icon';
import { formatSidebarTime, getSessionTitle } from '@/components/dashboard/session-display';
import {
  AgentInstanceResponse,
  AgentProfile,
  PrincipalResponse,
  TaskActivityResponse,
  TaskCommentResponse,
  TaskReactionSummary,
  TaskSessionRef,
} from '@/lib/backend-api';
import { EmojiPicker } from '@/components/ui/emoji-picker';
import { SelectionActionsMenu } from '@/components/dashboard/selection-actions-menu';
import { CommentComposer, CommentEditor, type CommentComposerHandle } from './comment-composer';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  principalDisplayName,
  principalForAvatar,
  principalFromResponse,
  type Principal,
} from '@/lib/principals';
import { useArrivals } from '@/lib/hooks/use-arrivals';
import { cn } from '@/lib/utils';
import { isNoteComment, stripNotePrefix, type WaitingAgent } from '@/lib/task-mentions';
import { askersFromComments, openQuestion } from '@/lib/task-questions';
import { WaitingOnPill } from '@/components/dashboard/waiting-on-pill';

// See rule 1. Both values are used by the composer too, so the stream and the
// box you type into share a left edge.
const ROW_INSET = 'border px-3';
const CARD_ROW = `${ROW_INSET} rounded-lg border-border bg-card`;
const BARE_ROW = `${ROW_INSET} border-transparent`;

/** A root comment and the replies hanging off it. Never deeper than this. */
type Thread = { root: TaskCommentResponse; replies: TaskCommentResponse[] };

type Entry =
  | { kind: 'thread'; id: string; at: string; thread: Thread }
  | { kind: 'activity'; id: string; at: string; items: TaskActivityResponse[] }
  | {
      kind: 'session';
      id: string;
      at: string;
      session: AgentInstanceResponse;
      absorbed: TaskActivityResponse[];
    };

const STATUS_LABELS: Record<string, string> = {
  backlog: 'Backlog',
  todo: 'Todo',
  in_progress: 'In Progress',
  in_review: 'In Review',
  done: 'Done',
  blocked: 'Blocked',
  cancelled: 'Cancelled',
};

function pretty(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'none';
  const text = String(value);
  return STATUS_LABELS[text] ?? text;
}

/** The one-line phrase an activity row reads as. */
export function activityText(entry: TaskActivityResponse): string {
  const d = entry.details ?? {};
  switch (entry.action) {
    case 'created':
      return 'created this task';
    case 'status_changed':
      return `moved from ${pretty(d.from)} to ${pretty(d.to)}`;
    case 'priority_changed':
      return `changed priority from ${pretty(d.from)} to ${pretty(d.to)}`;
    case 'assigned':
      return d.to ? 'changed the assignee' : 'cleared the assignee';
    case 'title_changed':
      return 'edited the title';
    case 'description_changed':
      return 'edited the description';
    case 'label_added':
      return `added label ${pretty(d.label)}`;
    case 'label_removed':
      return `removed label ${pretty(d.label)}`;
    case 'due_date_set':
      return d.to ? 'set a due date' : 'removed the due date';
    case 'start_date_set':
      return d.to ? 'set a start date' : 'removed the start date';
    case 'project_changed':
      return 'moved this task to another project';
    case 'parent_changed':
      return d.to ? 'changed the parent task' : 'removed the parent task';
    // A `#` in a session's message; the row's "via" names the session.
    case 'referenced':
      return 'referenced this task';
    default:
      return entry.action.replace(/_/g, ' ');
  }
}

/**
 * A session's name as a "Created in" / "via" line reads it. Not
 * `getSessionTitle`: a ref carries no transcript, so that helper would fall
 * back to the bare agent name for every unnamed one.
 */
export function sessionRefTitle(ref: TaskSessionRef): string {
  if (ref.name) return ref.name;
  const agent = ref.agent_type_name;
  return agent ? `a ${agent.charAt(0).toUpperCase()}${agent.slice(1)} session` : 'a session';
}

/** id → ref, for the rows that name a session. */
type SessionRefs = Map<string, TaskSessionRef>;

const NO_SESSION_REFS: TaskSessionRef[] = [];

/** The session a row came from, when the viewer may open it. */
function rowSessionRef(refs: SessionRefs, instanceId: unknown): TaskSessionRef | undefined {
  return typeof instanceId === 'string' ? refs.get(instanceId) : undefined;
}

/**
 * A click on a session link, handed to the host instead of navigating: the
 * peek panel can show the session beside the plugin page rather than leave it.
 * Only a plain left click; ⌘/Ctrl/Shift/middle-click still opens the link the
 * browser's way (new tab, new window). Undefined without a handler, so the
 * link stays a plain link.
 */
export function sessionLinkClick(
  sessionId: string,
  onOpenSession: ((sessionId: string) => void) | undefined,
): React.MouseEventHandler<HTMLAnchorElement> | undefined {
  if (!onOpenSession) return undefined;
  return (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpenSession(sessionId);
  };
}

/**
 * The host's way to open a session, for every session link the timeline draws
 * ("via", a session card's Open). A context rather than a prop threaded
 * through threads, comments and activity runs to reach the links at the
 * leaves.
 */
const OpenSessionContext = createContext<((sessionId: string) => void) | undefined>(undefined);

/** "Created in <session>" under a task's title; nothing when the viewer can't open it. */
export function CreatedInSession({
  sessionRef,
  onOpenSession,
}: {
  sessionRef: TaskSessionRef | undefined;
  /** Open the session in place; without it the line is a plain link. */
  onOpenSession?: (sessionId: string) => void;
}) {
  if (!sessionRef) return null;
  return (
    <Link
      href={`/dashboard/sessions/${sessionRef.id}`}
      onClick={sessionLinkClick(sessionRef.id, onOpenSession)}
      className="group/created inline-flex max-w-full cursor-pointer items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
    >
      <span className="shrink-0 font-medium">Created in</span>
      <span className="truncate group-hover/created:text-foreground">
        {sessionRefTitle(sessionRef)}
      </span>
    </Link>
  );
}

/** "via <session>" after a comment's or a change's byline. */
function ViaSession({ sessionRef }: { sessionRef: TaskSessionRef }) {
  const onOpenSession = useContext(OpenSessionContext);
  return (
    <Link
      href={`/dashboard/sessions/${sessionRef.id}`}
      onClick={sessionLinkClick(sessionRef.id, onOpenSession)}
      className="min-w-0 cursor-pointer truncate text-xs text-muted-foreground transition-colors hover:text-foreground hover:underline"
    >
      via {sessionRefTitle(sessionRef)}
    </Link>
  );
}

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * Group a flat comment list into one-level threads.
 *
 * Built from `parent_comment_id` rather than from arrival order: the server
 * already sends the list threaded, but a client that silently depends on that
 * ordering breaks in a way nobody notices until a reply renders as a root.
 * A reply whose root isn't in the list is promoted to a root — a comment that
 * exists must be readable.
 */
export function buildThreads(comments: TaskCommentResponse[]): Thread[] {
  const threads = new Map<string, Thread>();
  const order: string[] = [];
  const orphans: TaskCommentResponse[] = [];

  for (const comment of comments) {
    if (comment.parent_comment_id === null) {
      threads.set(comment.id, { root: comment, replies: [] });
      order.push(comment.id);
    }
  }
  for (const comment of comments) {
    if (comment.parent_comment_id === null) continue;
    const thread = threads.get(comment.parent_comment_id);
    if (thread) thread.replies.push(comment);
    else orphans.push(comment);
  }
  for (const orphan of orphans) {
    threads.set(orphan.id, { root: orphan, replies: [] });
    order.push(orphan.id);
  }

  const out = order.map((id) => threads.get(id)!);
  out.sort((a, b) => a.root.created_at.localeCompare(b.root.created_at));
  for (const thread of out) {
    thread.replies.sort((a, b) => a.created_at.localeCompare(b.created_at));
  }
  return out;
}

/**
 * Fold the three sources into one ordered stream.
 *
 * Sessions are placed at their start time and swallow the activity rows they
 * caused (rule 3); whatever is left merges by kind, so a burst of edits becomes
 * one line and a back-and-forth becomes one card.
 */
export function buildEntries(
  comments: TaskCommentResponse[],
  activity: TaskActivityResponse[],
  sessions: AgentInstanceResponse[],
): Entry[] {
  // Threads are placed by their ROOT's timestamp (rule 4), so a reply never
  // pulls its thread down the page away from the conversation it belongs to.
  const threads = buildThreads(comments);
  // Only a session that is actually on this task can absorb anything. An
  // activity row naming a session the task no longer links to (unlinked, or
  // deleted) would otherwise be bucketed against a card that never renders and
  // vanish from the timeline — the change really happened, so it stays as a
  // normal line instead.
  // Only the session's status churn folds, too: a row marked `direct` is a
  // change the session made itself (`vicoa task update` — "set it blocked"),
  // and that is the line worth reading, not one to tuck into the card. Nor
  // does anything that isn't a status change (a `referenced` row): the card
  // counts what it absorbs as status changes.
  const linked = new Set(sessions.map((session) => session.id));
  const bySession = new Map<string, TaskActivityResponse[]>();
  const loose: TaskActivityResponse[] = [];
  for (const row of activity) {
    const instanceId = row.details?.agent_instance_id;
    const direct = row.details?.direct === true;
    const churn = row.action === 'status_changed' && !direct;
    if (typeof instanceId === 'string' && linked.has(instanceId) && churn) {
      const bucket = bySession.get(instanceId);
      if (bucket) bucket.push(row);
      else bySession.set(instanceId, [row]);
    } else {
      loose.push(row);
    }
  }

  type Raw =
    | { at: string; kind: 'comment'; thread: Thread }
    | { at: string; kind: 'activity'; row: TaskActivityResponse }
    | { at: string; kind: 'session'; session: AgentInstanceResponse };

  const raw: Raw[] = [
    ...threads.map((thread) => ({
      at: thread.root.created_at,
      kind: 'comment' as const,
      thread,
    })),
    ...loose.map((row) => ({ at: row.created_at, kind: 'activity' as const, row })),
    // A session with no start time sorts to the top rather than being dropped;
    // it is still a real link on the task.
    ...sessions.map((session) => ({
      at: session.started_at ?? new Date(0).toISOString(),
      kind: 'session' as const,
      session,
    })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const entries: Entry[] = [];
  for (const item of raw) {
    const last = entries[entries.length - 1];
    if (item.kind === 'comment') {
      // Never merged with the thread before it (rule 2): each thread owns its
      // own card because each thread owns its own reply box.
      entries.push({
        kind: 'thread',
        id: `c-${item.thread.root.id}`,
        at: item.at,
        thread: item.thread,
      });
    } else if (item.kind === 'activity') {
      if (last?.kind === 'activity') last.items.push(item.row);
      else
        entries.push({ kind: 'activity', id: `a-${item.row.id}`, at: item.at, items: [item.row] });
    } else {
      entries.push({
        kind: 'session',
        id: `s-${item.session.id}`,
        at: item.at,
        session: item.session,
        absorbed: bySession.get(item.session.id) ?? [],
      });
    }
  }
  return entries;
}

/**
 * "Nick and Ada reacted with 👍" — the sentence a pill's tooltip reads.
 *
 * The signed-in user comes first and reads as "You", the way Slack and GitHub
 * put you at the front of your own reactions. Past the server's cap the
 * remainder collapses to "and N others" rather than the list simply ending,
 * so the tooltip never quietly under-reports who is on a pill.
 */
export function describeReactors(
  reaction: TaskReactionSummary,
  viewer: Principal | null,
): string {
  const named = reaction.reactors.map((r) => {
    const principal = principalFromResponse(r);
    const isViewer = !!viewer?.id && r.id === viewer.id;
    return isViewer ? 'You' : principalDisplayName(principal, viewer);
  });
  const mine = named.indexOf('You');
  if (mine > 0) named.unshift(...named.splice(mine, 1));

  const unnamed = reaction.count - named.length;
  if (unnamed > 0) named.push(`${unnamed} other${unnamed === 1 ? '' : 's'}`);

  const people =
    named.length <= 1
      ? (named[0] ?? 'Someone')
      : `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]}`;
  return `${people} reacted with ${reaction.emoji}`;
}

/**
 * The pill row plus its add button.
 *
 * The add button opens the shared `<EmojiPicker>` — the one project icons and
 * avatars already use — in its `reaction` variant: a curated set of things
 * people actually answer with, a search box, and "All emoji" for the full
 * Unicode set behind a click. A fixed six-emoji strip is the thing this
 * replaces; there is no reason a reaction can be 👍 but not 🤯.
 */
export function ReactionRow({
  reactions,
  viewer,
  onToggle,
  className,
}: {
  reactions: TaskReactionSummary[];
  /** Resolves a nameless reactor to "You" rather than "Unknown". */
  viewer: Principal | null;
  /** Omitted on a read-only surface (P4's public board): pills still show
   *  who reacted, but nothing is clickable and there is no picker. */
  onToggle?: (emoji: string) => void;
  className?: string;
}) {
  const [picking, setPicking] = useState(false);
  const arrived = useArrivals(reactions.map((reaction) => reaction.emoji));
  if (!onToggle) {
    if (reactions.length === 0) return null;
    return (
      <div className={cn('flex flex-wrap items-center gap-1', className)}>
        <TooltipProvider delayDuration={200}>
          {reactions.map((reaction) => (
            <Tooltip key={reaction.emoji}>
              <TooltipTrigger asChild>
                <span className="flex items-center gap-1 rounded-full border bg-muted/50 px-1.5 py-0.5 text-[11px]">
                  {reaction.emoji} {reaction.count}
                </span>
              </TooltipTrigger>
              <TooltipContent className="max-w-56">
                {describeReactors(reaction, viewer)}
              </TooltipContent>
            </Tooltip>
          ))}
        </TooltipProvider>
      </div>
    );
  }
  return (
    <div className={cn('flex flex-wrap items-center gap-1', className)}>
      <TooltipProvider delayDuration={200}>
        {reactions.map((reaction) => (
          <Tooltip key={reaction.emoji}>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => onToggle(reaction.emoji)}
                className={cn(
                  'flex cursor-pointer items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px] transition-colors',
                  arrived(reaction.emoji) && 'motion-pop-in',
                  reaction.reacted
                    ? 'border-primary/40 bg-primary/10 text-foreground'
                    : 'bg-muted/50 hover:bg-muted',
                )}
              >
                {reaction.emoji} <RollingNumber value={reaction.count} />
              </button>
            </TooltipTrigger>
            <TooltipContent className="max-w-56">
              {describeReactors(reaction, viewer)}
            </TooltipContent>
          </Tooltip>
        ))}
      </TooltipProvider>
      <Popover open={picking} onOpenChange={setPicking}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label="Add reaction"
            className="flex size-6 cursor-pointer items-center justify-center rounded-full border text-muted-foreground/60 transition-colors hover:bg-accent hover:text-foreground"
          >
            <SmilePlus className="size-3.5" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-auto p-0">
          <EmojiPicker
            variant="reaction"
            onSelect={(emoji) => {
              onToggle(emoji);
              setPicking(false);
            }}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}

/** Callbacks for a comment the viewer wrote. Omitted on a read-only surface. */
type CommentActions = {
  onEdit?: (commentId: string, body: string) => Promise<void>;
  onDelete?: (commentId: string) => void;
};

function CommentBody({
  comment,
  viewer,
  sessionRefs,
  onToggleReaction,
  onEdit,
  onDelete,
}: {
  comment: TaskCommentResponse;
  viewer: Principal | null;
  sessionRefs: SessionRefs;
  onToggleReaction?: (commentId: string, emoji: string) => void;
} & CommentActions) {
  const [editing, setEditing] = useState(false);
  const author = principalFromResponse(comment.author);
  const via = rowSessionRef(sessionRefs, comment.agent_instance_id);
  // null once deleted: what's left is a tombstone.
  const body = comment.deleted_at === null ? comment.body : null;
  // Only the author may rewrite or remove a comment (the server holds the same
  // line). A comment an agent posted with your key is the agent's, not yours.
  const mine =
    body !== null &&
    !!viewer?.id &&
    comment.author.type === 'user' &&
    comment.author.id === viewer.id;
  const canEdit = mine && !!onEdit;
  const canDelete = mine && !!onDelete;
  // A `/note` comment (it woke nobody) reads as an aside: the prefix is the
  // instruction, not the content, so it is replaced by a badge.
  const note = body !== null && isNoteComment(body);
  const shown = body !== null && note ? stripNotePrefix(body) : body;
  // An agent's question that still waits: "Waiting on Nick" until it closes.
  const question = openQuestion(comment);
  return (
    <div className="group/comment">
      <div className="flex items-center gap-2">
        <PrincipalAvatar principal={principalForAvatar(author, viewer)} size="xs" />
        <span className="text-sm font-medium">
          {principalDisplayName(author, viewer)}
        </span>
        {comment.author.type === 'agent' && (
          <span className="rounded bg-muted px-1 py-px text-[10px] text-muted-foreground">
            agent
          </span>
        )}
        {note && (
          <span
            className="rounded border border-dashed border-border px-1 py-px text-[10px] text-muted-foreground"
            title="A note: it woke nobody"
          >
            Note
          </span>
        )}
        {question && (
          <WaitingOnPill
            people={[question.addressee]}
            viewerId={viewer?.id ?? null}
            className="shrink-0"
          />
        )}
        {/* Holds its width like the activity line's time, so in a narrow
            column (the peek panel) the "via" link truncates first instead of
            the time breaking over two lines. */}
        <span className="shrink-0 text-xs text-muted-foreground">
          {timeLabel(comment.created_at)}
        </span>
        {via && <ViaSession sessionRef={via} />}
        {comment.edited_at && (
          <span className="text-xs text-muted-foreground/60">(edited)</span>
        )}
        {(canEdit || canDelete) && !editing && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="Comment actions"
                // -my-1 keeps the 24px target from making the byline taller.
                className="-my-1 ml-auto flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/comment:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100"
              >
                <MoreHorizontal className="size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-36">
              {canEdit && (
                <DropdownMenuItem onSelect={() => setEditing(true)}>
                  <Pencil />
                  Edit
                </DropdownMenuItem>
              )}
              {canEdit && canDelete && <DropdownMenuSeparator />}
              {canDelete && (
                <DropdownMenuItem variant="destructive" onSelect={() => onDelete(comment.id)}>
                  <Trash2 />
                  Delete
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {body === null ? (
        // The tombstone stays: its replies are still on screen under it, and a
        // thread with a hole where its opening post was is unreadable.
        <div className="mt-1.5 text-sm italic text-muted-foreground/60">
          This comment was deleted.
        </div>
      ) : (
        <>
          {/* Body starts at the avatar's left edge, not indented under the
              name — the indent buys nothing and costs the column. Agents
              write long unbroken runs (`A/B/C/…`, paths, ids); `anywhere`
              breaks them inside the card instead of past its edge. */}
          {editing && canEdit ? (
            <CommentEditor
              initialValue={body}
              onCancel={() => setEditing(false)}
              onSave={async (body) => {
                await onEdit(comment.id, body);
                setEditing(false);
              }}
            />
          ) : (
            <div
              className={cn(
                'mt-1.5 text-sm leading-relaxed [overflow-wrap:anywhere]',
                note && 'text-muted-foreground',
              )}
            >
              <MessageMarkdown>{shown ?? ''}</MessageMarkdown>
            </div>
          )}
          <ReactionRow
            className="mt-2"
            reactions={comment.reactions}
            viewer={viewer}
            onToggle={onToggleReaction ? (emoji) => onToggleReaction(comment.id, emoji) : undefined}
          />
        </>
      )}
    </div>
  );
}

/** The agent that wrote in the thread most recently: who a plain reply wakes. */
function threadAgentId(thread: Thread): string | null {
  const comments = [thread.root, ...thread.replies];
  for (let i = comments.length - 1; i >= 0; i -= 1) {
    const c = comments[i];
    if (c.author.type === 'agent' && c.author.id && c.body !== null) return c.author.id;
  }
  return null;
}

function ThreadCard({
  thread,
  viewer,
  sessionRefs,
  composerAgents,
  composerPeople,
  askers,
  taskClosed,
  onToggleReaction,
  onReply,
  onEdit,
  onDelete,
}: {
  thread: Thread;
  viewer: Principal | null;
  sessionRefs: SessionRefs;
  composerAgents?: AgentProfile[];
  composerPeople?: PrincipalResponse[];
  askers?: WaitingAgent[];
  taskClosed?: boolean;
  onToggleReaction?: (commentId: string, emoji: string) => void;
  onReply?: (parentCommentId: string, body: string) => Promise<void>;
} & CommentActions) {
  const cardRef = useRef<HTMLDivElement>(null);
  const arrived = useArrivals(thread.replies.map((reply) => reply.id));
  const composerRef = useRef<CommentComposerHandle>(null);
  const getCard = useCallback(() => cardRef.current, []);
  const addAnnotation = useCallback(
    (quote: string) => composerRef.current?.addAnnotation(quote) ?? null,
    [],
  );
  const commentAnnotation = useCallback((id: string, comment: string, send: boolean) => {
    composerRef.current?.commentAnnotation(id, comment, { send });
  }, []);
  return (
    <div ref={cardRef} className={cn(CARD_ROW, 'px-0')}>
      <div className="px-3 py-2.5">
        <CommentBody
          comment={thread.root}
          viewer={viewer}
          sessionRefs={sessionRefs}
          onToggleReaction={onToggleReaction}
          onEdit={onEdit}
          onDelete={onDelete}
        />
      </div>
      {/* Not indented (rule 4). The card's edge already says these belong
          together, and there is no second level to distinguish them from — a
          reply cannot itself be replied to, so an indent would only encode
          depth that cannot exist. */}
      {thread.replies.map((reply) => (
        <Arrival key={reply.id} on={arrived(reply.id)}>
          <div className="border-t px-3 py-2.5">
            <CommentBody
              comment={reply}
              viewer={viewer}
              sessionRefs={sessionRefs}
              onToggleReaction={onToggleReaction}
              onEdit={onEdit}
              onDelete={onDelete}
            />
          </div>
        </Arrival>
      ))}
      {onReply && (
        <SelectionActionsMenu
          getContainer={getCard}
          addLabel="Add to reply"
          onAddToChat={addAnnotation}
          onCommentAnnotation={commentAnnotation}
        />
      )}
      {onReply && (
        <div className="border-t px-3 py-1.5">
          <CommentComposer
            ref={composerRef}
            variant="inline"
            placeholder="Leave a reply…"
            leading={
              <PrincipalAvatar
                principal={viewer ?? { type: 'user', name: null }}
                size="xs"
              />
            }
            onSubmit={(body) => onReply(thread.root.id, body)}
            agents={composerAgents}
            people={composerPeople}
            viewerId={viewer?.id ?? null}
            wake={
              composerAgents
                ? {
                    inThread: true,
                    threadAgentId: threadAgentId(thread),
                    assigneeAgentId: null,
                    taskClosed,
                    askers,
                  }
                : undefined
            }
          />
        </div>
      )}
    </div>
  );
}

function ActivityLine({
  row,
  viewer,
  sessionRefs,
}: {
  row: TaskActivityResponse;
  viewer: Principal | null;
  sessionRefs: SessionRefs;
}) {
  const actor = principalFromResponse(row.actor);
  const via = rowSessionRef(sessionRefs, row.details?.agent_instance_id);
  return (
    <div className={cn(BARE_ROW, 'flex items-center gap-2 py-1 text-xs text-muted-foreground')}>
      <PrincipalAvatar principal={principalForAvatar(actor, viewer)} size="xs" />
      <span className="min-w-0 truncate">
        <span className="text-foreground/70">{principalDisplayName(actor, viewer)}</span>{' '}
        {activityText(row)}
      </span>
      {via && <ViaSession sessionRef={via} />}
      <span className="shrink-0 opacity-50">{timeLabel(row.created_at)}</span>
    </div>
  );
}

function ActivityRun({
  rows,
  viewer,
  sessionRefs,
}: {
  rows: TaskActivityResponse[];
  viewer: Principal | null;
  sessionRefs: SessionRefs;
}) {
  const [open, setOpen] = useState(false);
  if (rows.length === 1) {
    return <ActivityLine row={rows[0]} viewer={viewer} sessionRefs={sessionRefs} />;
  }

  const actors = Array.from(
    new Set(
      rows.map((row) => principalDisplayName(principalFromResponse(row.actor), viewer)),
    ),
  );
  const lead = principalFromResponse(rows[0].actor);
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          BARE_ROW,
          'flex w-full cursor-pointer items-center gap-2 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground',
        )}
      >
        <PrincipalAvatar principal={principalForAvatar(lead, viewer)} size="xs" />
        <span>
          <span className="text-foreground/70">{actors.join(' & ')}</span> made {rows.length}{' '}
          changes
        </span>
        <span className="opacity-50">{timeLabel(rows[0].created_at)}</span>
        <ChevronDown className={cn('size-3 transition-transform', open && 'rotate-180')} />
      </button>
      <Collapse open={open}>
        <div className="ml-5 mt-1 space-y-0.5 border-l">
          {rows.map((row) => (
            <ActivityLine key={row.id} row={row} viewer={viewer} sessionRefs={sessionRefs} />
          ))}
        </div>
      </Collapse>
    </div>
  );
}

function SessionCard({
  session,
  absorbed,
}: {
  session: AgentInstanceResponse;
  absorbed: TaskActivityResponse[];
}) {
  const [open, setOpen] = useState(false);
  const onOpenSession = useContext(OpenSessionContext);
  const live = session.status === 'ACTIVE';
  return (
    <div className={cn(CARD_ROW, 'px-0')}>
      <div className="flex items-center gap-2 px-3 py-2.5">
        <SessionAgentIcon
          agentTypeName={session.agent_type_name}
          status={session.status}
          size={16}
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{getSessionTitle(session)}</div>
          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
            {live ? (
              <span className="flex items-center gap-1 text-emerald-500">
                <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
                running
              </span>
            ) : (
              <span>{String(session.status).toLowerCase()}</span>
            )}
            <span className="opacity-40">·</span>
            <span>{formatSidebarTime(session)}</span>
          </div>
        </div>
        {/* The session route itself — `/dashboard?instance=` was never read by
            anything, so it just landed on the dashboard home ("start a new
            session"), which is the opposite of opening this session. */}
        <Link
          href={`/dashboard/sessions/${session.id}`}
          onClick={sessionLinkClick(session.id, onOpenSession)}
          className="flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          Open <ExternalLink className="size-3" />
        </Link>
      </div>
      {absorbed.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="flex w-full cursor-pointer items-center gap-1.5 border-t px-3 py-1.5 text-left text-[11px] text-muted-foreground/70 transition-colors hover:text-muted-foreground"
          >
            <ChevronDown className={cn('size-3 transition-transform', open && 'rotate-180')} />
            {absorbed.length} status change{absorbed.length === 1 ? '' : 's'} from this session
          </button>
          <Collapse open={open}>
            <div className="space-y-1 border-t px-3 py-2 text-[11px] text-muted-foreground">
              {absorbed.map((row) => (
                <div key={row.id}>{activityText(row)}</div>
              ))}
            </div>
          </Collapse>
        </>
      )}
    </div>
  );
}

export function TaskTimeline({
  comments,
  activity,
  sessions,
  sessionRefs = NO_SESSION_REFS,
  viewer,
  onToggleCommentReaction,
  onReply,
  onEditComment,
  onDeleteComment,
  onOpenSession,
  composerAgents,
  composerPeople,
  taskClosed,
}: {
  comments: TaskCommentResponse[];
  activity: TaskActivityResponse[];
  sessions: AgentInstanceResponse[];
  /** The timeline's `sessions`: what a "via" line may name and link to. */
  sessionRefs?: TaskSessionRef[];
  /** The signed-in user, so a nameless principal can still read as "You". */
  viewer: Principal | null;
  /** Omitted on a read-only surface (P4's public board): reactions are shown, not toggled. */
  onToggleCommentReaction?: (commentId: string, emoji: string) => void;
  /** Omitted on a read-only surface (P4's public board): no composer, no Reply. */
  onReply?: (parentCommentId: string, body: string) => Promise<void>;
  /** Edit / Delete on the viewer's own comments. Omitted where there is no ⋯ menu. */
  onEditComment?: (commentId: string, body: string) => Promise<void>;
  onDeleteComment?: (commentId: string) => void;
  /** Open a session from a "via" line or a session card in place (the peek
   *  panel). Omitted, those are plain links to the session page. */
  onOpenSession?: (sessionId: string) => void;
  /** The viewer's agents, for the reply boxes' `@` picker and wake hint. */
  composerAgents?: AgentProfile[];
  /** The people who can see the task, for the reply boxes' `@` picker. */
  composerPeople?: PrincipalResponse[];
  /** The task is Done or Cancelled, so only an `@` in a reply wakes an agent. */
  taskClosed?: boolean;
}) {
  const entries = useMemo(
    () => buildEntries(comments, activity, sessions),
    [comments, activity, sessions],
  );
  const refs = useMemo<SessionRefs>(
    () => new Map(sessionRefs.map((ref) => [ref.id, ref])),
    [sessionRefs],
  );
  // Agents waiting on the viewer: any reply of theirs answers them.
  const viewerId = viewer?.id ?? null;
  const askers = useMemo(() => askersFromComments(comments, viewerId), [comments, viewerId]);
  const arrived = useArrivals(entries.map((entry) => entry.id));

  return (
    <OpenSessionContext.Provider value={onOpenSession}>
      <div className="space-y-1.5">
        {entries.map((entry) => (
          <Arrival key={entry.id} on={arrived(entry.id)} className="[--motion-gap:0.375rem]">
            {entry.kind === 'thread' ? (
              <ThreadCard
                thread={entry.thread}
                viewer={viewer}
                sessionRefs={refs}
                composerAgents={composerAgents}
                composerPeople={composerPeople}
                askers={askers}
                taskClosed={taskClosed}
                onToggleReaction={onToggleCommentReaction}
                onReply={onReply}
                onEdit={onEditComment}
                onDelete={onDeleteComment}
              />
            ) : entry.kind === 'activity' ? (
              <ActivityRun rows={entry.items} viewer={viewer} sessionRefs={refs} />
            ) : (
              <SessionCard session={entry.session} absorbed={entry.absorbed} />
            )}
          </Arrival>
        ))}
      </div>
    </OpenSessionContext.Provider>
  );
}

export type { Entry, Thread, Principal };
