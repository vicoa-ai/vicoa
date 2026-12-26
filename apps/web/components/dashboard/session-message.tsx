'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ChevronRight, MessageCircle } from 'lucide-react';

import { CollapsibleUserMessage } from '@/components/dashboard/collapsible-user-message';
import { MessageMarkdown } from '@/components/ui/message-markdown';
import { formatDateGroup, parseUTCTimestamp } from '@/lib/message-grouping';
import type { SessionEventTone, SessionMessage } from '@/lib/session-messages';
import { cn } from '@/lib/utils';

const DOT: Record<SessionEventTone, string> = {
  neutral: 'bg-muted-foreground/50',
  warning: 'bg-warning',
  error: 'bg-destructive',
  success: 'bg-success',
};

/** Plain text on a public share page, whose reader has no dashboard to open it
 *  in. */
function SenderTitle({ message }: { message: SessionMessage }) {
  const linked = usePathname()?.startsWith('/dashboard') ?? false;
  const title = message.title ?? 'another session';
  const className = 'min-w-0 truncate font-medium text-foreground';
  if (!linked) return <span className={className}>{title}</span>;
  return (
    <Link
      href={`/dashboard/sessions/${encodeURIComponent(message.fromSessionId)}`}
      title={title}
      className={cn(className, 'cursor-pointer hover:underline hover:underline-offset-2')}
    >
      {title}
    </Link>
  );
}

interface SessionMessageProps {
  message: SessionMessage;
  createdAt: string;
  agentType: 'claude' | 'codex' | 'opencode';
  findQuery?: string;
  isFindActive?: boolean;
}

const FIND_RING = 'find-active-message rounded-xl ring-2 ring-amber-400 dark:ring-amber-500';

function SessionEventLine({ message, findQuery, isFindActive, agentType }: SessionMessageProps) {
  const [open, setOpen] = useState(false);
  const { event } = message;
  if (!event) return null;
  const shown = open || !!findQuery;
  return (
    <div className={cn('px-4 font-mono text-xs text-muted-foreground', isFindActive && FIND_RING)}>
      <div className="flex min-w-0 items-center gap-2">
        <span className={cn('size-1.5 shrink-0 rounded-full', DOT[event.tone])} aria-hidden />
        <span className="flex min-w-0 items-baseline gap-1">
          <SenderTitle message={message} />
          <span className="shrink-0">{event.words}</span>
        </span>
        {event.showBodyLabel && (
          <button
            type="button"
            onClick={() => setOpen((current) => !current)}
            aria-expanded={shown}
            className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 text-[11px] text-muted-foreground/60 transition-colors hover:text-muted-foreground"
          >
            <ChevronRight className={cn('size-3 transition-transform', shown && 'rotate-90')} />
            {event.showBodyLabel}
          </button>
        )}
      </div>
      {event.showBodyLabel && shown && (
        <div className="markdown-content mt-1.5 ml-[3px] border-l-2 border-border pl-4 text-xs leading-relaxed">
          <MessageMarkdown agentType={agentType} highlightQuery={findQuery}>
            {message.body}
          </MessageMarkdown>
        </div>
      )}
    </div>
  );
}

export function SessionMessageRow(props: SessionMessageProps) {
  const { message, createdAt, agentType, findQuery, isFindActive } = props;
  if (message.event) return <SessionEventLine {...props} />;
  return (
    <div
      className={cn(
        'rounded-md border-l-2 border-ring/60 bg-muted px-4 py-2.5 font-mono',
        isFindActive && FIND_RING,
      )}
    >
      <div className="mb-1.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <MessageCircle className="size-3.5 shrink-0" aria-hidden />
        <span className="shrink-0">{message.isAnswer ? 'Answer from session' : 'From session'}</span>
        <SenderTitle message={message} />
        <span className="ml-auto shrink-0 pl-2 text-[11px] text-muted-foreground/70">
          {createdAt ? formatDateGroup(parseUTCTimestamp(createdAt)) : ''}
        </span>
      </div>
      <CollapsibleUserMessage>
        <div className="markdown-content text-sm leading-relaxed">
          <MessageMarkdown agentType={agentType} highlightQuery={findQuery}>
            {message.body}
          </MessageMarkdown>
        </div>
      </CollapsibleUserMessage>
    </div>
  );
}
