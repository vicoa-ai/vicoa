'use client';

import type { ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { ChevronRight, MessageCircle } from 'lucide-react';

import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { CollapsibleUserMessage } from '@/components/dashboard/collapsible-user-message';
import { MessageActions, formatMessageTime } from '@/components/dashboard/message-actions';
import { MessageMarkdown } from '@/components/ui/message-markdown';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import { ReferenceLink } from '@/components/workspace/reference-link';
import { useChanged } from '@/lib/hooks/use-changed';
import { firstLine, type SessionEventTone, type SessionMessage } from '@/lib/session-messages';
import { isTextSelectionClick } from '@/lib/text-selection';
import { agentPrincipal, useAgentOfChat } from '@/lib/use-agent-profiles';
import { cn } from '@/lib/utils';

const TONE: Record<SessionEventTone, string> = {
  neutral: 'text-muted-foreground',
  warning: 'text-warning',
  error: 'text-destructive',
};

const FIND_RING = 'find-active-message ring-2 ring-amber-400 dark:ring-amber-500';

/** A public share page's reader has no dashboard to open the sender in, nor
 *  agents to know it as. */
function useInDashboard(): boolean {
  return usePathname()?.startsWith('/dashboard') ?? false;
}

function SenderIcon({ message: { agentTypeName, fromSessionId } }: { message: SessionMessage }) {
  const logo = agentTypeName ? (
    <AgentTypeIcon agentTypeName={agentTypeName} size={14} whiteForOpenAI />
  ) : (
    <MessageCircle className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
  );
  return useInDashboard() ? <ChatAvatar sessionId={fromSessionId} otherwise={logo} /> : logo;
}

function ChatAvatar({ sessionId, otherwise }: { sessionId: string; otherwise: ReactNode }) {
  const agent = useAgentOfChat(sessionId);
  return agent ? <PrincipalAvatar principal={agentPrincipal(agent)} size="xs" /> : otherwise;
}

function SenderTitle({ message, className }: { message: SessionMessage; className?: string }) {
  const linked = useInDashboard();
  const title = message.title ?? 'Another session';
  if (!linked) return <span className={cn('truncate', className)}>{title}</span>;
  return (
    <ReferenceLink
      kind="session"
      id={message.fromSessionId}
      title={`Open "${title}"`}
      className={cn('cursor-pointer truncate hover:underline hover:underline-offset-2', className)}
    >
      {title}
    </ReferenceLink>
  );
}

interface SessionMessageProps {
  message: SessionMessage;
  createdAt: string;
  agentType: 'claude' | 'codex' | 'opencode';
  expanded: boolean;
  onToggle: () => void;
  findQuery?: string;
  isFindActive?: boolean;
}

/** Where the user's own messages are, since it does the same here, but only
 *  outlined, and signed. */
function SessionInstruction({ message, createdAt, agentType, findQuery, isFindActive }: SessionMessageProps) {
  return (
    <div className="group/message flex justify-end">
      <div className="flex min-w-0 max-w-[85%] flex-col items-end gap-1.5">
        <span className="flex max-w-full items-center gap-1.5 px-1">
          <SenderTitle message={message} className="text-xs font-medium text-muted-foreground" />
          <SenderIcon message={message} />
        </span>
        <div
          className={cn(
            'min-w-0 max-w-full rounded-xl rounded-tr-sm border border-border px-4 py-2 font-mono text-sm leading-relaxed',
            isFindActive && FIND_RING,
          )}
        >
          <CollapsibleUserMessage fade="to-background">
            <div className="markdown-content">
              <MessageMarkdown agentType={agentType} highlightQuery={findQuery}>
                {message.body}
              </MessageMarkdown>
            </div>
          </CollapsibleUserMessage>
        </div>
        <MessageActions timestamp={createdAt} text={message.body} align="right" />
      </div>
    </div>
  );
}

/** One line, laid out as a tool run is. */
function SessionReport({
  message,
  createdAt,
  agentType,
  expanded,
  onToggle,
  findQuery,
  isFindActive,
}: SessionMessageProps) {
  const { event, body } = message;
  const open = body !== '' && (expanded || !!findQuery);
  const toggled = useChanged(expanded);
  const preview = open ? '' : firstLine(body);
  const line = (
    <>
      {event && (
        <span className={cn('shrink-0', TONE[event.tone])}>
          {event.words}
          {preview && ':'}
        </span>
      )}
      {preview && <span className="min-w-0 truncate text-muted-foreground">{preview}</span>}
      {body !== '' && (
        <ChevronRight
          className={cn('size-3.5 shrink-0 text-muted-foreground/60 transition-transform', open && 'rotate-90')}
        />
      )}
      <span className="ml-auto shrink-0 max-sm:hidden pl-2 text-[11px] text-muted-foreground/60 opacity-0 transition-opacity group-hover/report:opacity-100">
        {formatMessageTime(createdAt)}
      </span>
    </>
  );
  const rest = 'flex min-w-0 flex-1 items-center gap-1.5 text-left select-text';
  return (
    <div className={cn('rounded-xl px-4 py-0.5 font-mono text-sm leading-relaxed', isFindActive && FIND_RING)}>
      <div
        className={cn(
          // -mx cancels the hover padding, so the text lines up with the prose.
          'group/report -mx-0.5 flex min-w-0 items-center gap-1.5 rounded px-0.5 py-0.5',
          body !== '' && 'hover:bg-muted/40',
        )}
      >
        <SenderIcon message={message} />
        <SenderTitle message={message} className="max-w-[45%] shrink-0 text-foreground" />
        {body === '' ? (
          <span className={rest}>{line}</span>
        ) : (
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? 'Hide the message' : undefined}
            onClick={(event) => {
              if (!isTextSelectionClick(event)) onToggle();
            }}
            className={cn(rest, 'cursor-pointer')}
          >
            {line}
          </button>
        )}
      </div>
      {open && (
        <div
          className={cn(
            'markdown-content my-1.5 rounded-lg border border-border/60 px-3 py-2',
            toggled && 'motion-fade-in',
          )}
        >
          <MessageMarkdown agentType={agentType} highlightQuery={findQuery}>
            {body}
          </MessageMarkdown>
        </div>
      )}
    </div>
  );
}

export function SessionMessageRow(props: SessionMessageProps) {
  return props.message.isInstruction ? <SessionInstruction {...props} /> : <SessionReport {...props} />;
}
