'use client';

import { useState } from 'react';
import { usePathname } from 'next/navigation';
import { FileText, NotebookPen } from 'lucide-react';

import { AutomationIcon } from '@/components/dashboard/automation-icon';
import { Collapse } from '@/components/ui/collapse';
import { TextSwap } from '@/components/ui/swap';
import { ReferenceLink } from '@/components/workspace/reference-link';
import type { AgentReport, DocumentLine } from '@/lib/agent-chat-messages';
import type { AgentDocumentName } from '@/lib/backend-api';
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
          {line.words}
        </button>
      ) : (
        <span className="min-w-0 break-words">{line.words}</span>
      )}
      <Collapse open={line.undone || !!actions?.canUndo(line.document)} axis="x" className="shrink-0">
        <button
          type="button"
          disabled={undoing || line.undone}
          onClick={() => void undo()}
          className="cursor-pointer text-muted-foreground/60 transition-colors enabled:hover:text-foreground disabled:cursor-default"
        >
          <TextSwap>{line.undone ? 'Undone' : 'Undo'}</TextSwap>
        </button>
      </Collapse>
    </div>
  );
}

export function AgentLineRow({
  messageId,
  line,
  documentActions,
  isFindActive,
}: {
  messageId: string;
  line: DocumentLine;
  documentActions?: DocumentLineActions;
  isFindActive: boolean;
}) {
  return (
    <div className={cn('rounded-xl px-4 py-0.5 font-mono', isFindActive && FIND_RING)}>
      <DocumentNote messageId={messageId} line={line} actions={documentActions} />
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
