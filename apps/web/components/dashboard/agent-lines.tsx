'use client';

import { useState } from 'react';
import { usePathname } from 'next/navigation';
import { ChevronRight, FileText, NotebookPen } from 'lucide-react';

import { AutomationIcon } from '@/components/dashboard/automation-icon';
import { formatMessageTime } from '@/components/dashboard/message-actions';
import { Collapse } from '@/components/ui/collapse';
import { TextSwap } from '@/components/ui/swap';
import { ReferenceLink } from '@/components/workspace/reference-link';
import type { AgentLine, AgentReport, DocumentLine, FreshLine } from '@/lib/agent-chat-messages';
import type { AgentDocumentName } from '@/lib/backend-api';
import { useChanged } from '@/lib/hooks/use-changed';
import { isTextSelectionClick } from '@/lib/text-selection';
import { cn } from '@/lib/utils';

const FIND_RING = 'find-active-message ring-2 ring-amber-400 dark:ring-amber-500';

/** What a reader who may run the agent can do from a line about one of its
 *  documents. */
export interface DocumentLineActions {
  show: (document: AgentDocumentName) => void;
  canUndo: (document: AgentDocumentName) => boolean;
  undo: (messageId: string, line: DocumentLine) => Promise<void>;
}

const NOTES = {
  memory: { icon: NotebookPen, title: 'Open memory' },
  instructions: { icon: FileText, title: 'Open instructions' },
} as const;

function DocumentNote({
  messageId,
  line,
  actions,
}: {
  messageId: string;
  line: DocumentLine;
  actions?: DocumentLineActions;
}) {
  const { icon: Icon, title } = NOTES[line.document];
  const [undoing, setUndoing] = useState(false);
  const words = <TextSwap>{line.words}</TextSwap>;
  const undo = async () => {
    setUndoing(true);
    await actions?.undo(messageId, line);
    setUndoing(false);
  };
  return (
    <div className="flex min-w-0 items-start gap-2 text-xs leading-relaxed text-muted-foreground/80">
      <Icon className="mt-[3px] size-3.5 shrink-0" aria-hidden />
      {actions ? (
        <button
          type="button"
          title={title}
          onClick={(event) => {
            if (!isTextSelectionClick(event)) actions.show(line.document);
          }}
          className="min-w-0 cursor-pointer break-words text-left transition-colors select-text hover:text-foreground"
        >
          {words}
        </button>
      ) : (
        <span className="min-w-0 break-words">{words}</span>
      )}
      <Collapse open={!!actions?.canUndo(line.document) && !line.undone} axis="x" className="shrink-0">
        <button
          type="button"
          disabled={undoing}
          onClick={() => void undo()}
          className="cursor-pointer text-muted-foreground/60 transition-colors hover:text-foreground disabled:cursor-default disabled:opacity-60"
        >
          Undo
        </button>
      </Collapse>
    </div>
  );
}

function StartedFresh({
  line,
  createdAt,
  expanded,
  onToggle,
}: {
  line: FreshLine;
  createdAt: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  const toggled = useChanged(expanded);
  const words = `Started fresh, ${formatMessageTime(createdAt)}`;
  const rule = <span className="h-px flex-1 bg-border dark:bg-foreground/10" />;
  const shared = 'flex w-full items-center gap-3 text-xs text-muted-foreground/75';
  if (line.kept.length === 0) {
    return (
      <div className={shared}>
        {rule}
        {words}
        {rule}
      </div>
    );
  }
  return (
    <>
      <button
        type="button"
        aria-expanded={expanded}
        title="What it kept"
        onClick={(event) => {
          if (!isTextSelectionClick(event)) onToggle();
        }}
        className={cn(shared, 'cursor-pointer transition-colors hover:text-foreground')}
      >
        {rule}
        <span className="flex items-center gap-1.5">
          {words}
          <ChevronRight className={cn('size-3 shrink-0 transition-transform', expanded && 'rotate-90')} />
        </span>
        {rule}
      </button>
      {expanded && (
        <ul
          className={cn(
            'mt-3 list-disc rounded-lg border border-border/70 py-2 pl-7 pr-3 text-xs leading-relaxed marker:text-muted-foreground/60',
            toggled && 'motion-fade-in',
          )}
        >
          {line.kept.map((entry) => (
            <li key={entry}>{entry}</li>
          ))}
        </ul>
      )}
    </>
  );
}

export function AgentLineRow({
  messageId,
  line,
  createdAt,
  expanded,
  onToggle,
  documentActions,
  isFindActive,
}: {
  messageId: string;
  line: AgentLine;
  createdAt: string;
  expanded: boolean;
  onToggle: () => void;
  documentActions?: DocumentLineActions;
  isFindActive: boolean;
}) {
  return (
    <div className={cn('rounded-xl font-mono', line.kind === 'document' && 'px-4 py-0.5', isFindActive && FIND_RING)}>
      {line.kind === 'document' ? (
        <DocumentNote messageId={messageId} line={line} actions={documentActions} />
      ) : (
        <StartedFresh line={line} createdAt={createdAt} expanded={expanded} onToggle={onToggle} />
      )}
    </div>
  );
}

/** Above the result of a scheduled run. A public share page's reader has no
 *  dashboard to open the run in. */
export function ReportHeader({ report }: { report: AgentReport }) {
  const linked = usePathname()?.startsWith('/dashboard') ?? false;
  return (
    <div className="mb-1.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground/75">
      <AutomationIcon className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{report.title}</span>
      {linked && (
        <ReferenceLink
          kind="session"
          id={report.sessionId}
          className="shrink-0 cursor-pointer text-reference hover:underline hover:underline-offset-2"
        >
          Open run
        </ReferenceLink>
      )}
    </div>
  );
}
