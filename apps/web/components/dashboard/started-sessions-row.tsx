'use client';

import { ChevronRight } from 'lucide-react';

import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import { cn } from '@/lib/utils';
import type { RollupSession, WorkspaceRollup } from '@/lib/workspace/rollup';

export function StartedSessionsRow({
  rollup,
  open,
  holdsSelected,
  onToggle,
}: {
  /** Over every session below it, not only those it started itself. */
  rollup: WorkspaceRollup<RollupSession>;
  open: boolean;
  holdsSelected: boolean;
  onToggle: () => void;
}) {
  const { count, running, unread } = rollup;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className={cn(
        'flex w-full cursor-pointer items-center gap-1 rounded-md py-0.5 pl-3 pr-2 text-left text-[11px] text-muted-foreground/60 transition-colors hover:text-muted-foreground',
        holdsSelected && !open && 'bg-foreground/[0.08] dark:bg-foreground/10',
      )}
    >
      <ChevronRight className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')} />
      <span className="truncate">
        {count === 1 ? '1 session' : `${count} sessions`}
        {running > 0 && `, ${running} running`}
      </span>
      {!open && (
        <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-2">
          {running > 0 && <WorkingSpinner className="text-muted-foreground" />}
          {unread && (
            <>
              <span className="h-2 w-2 rounded-full bg-sky-400" aria-hidden />
              <span className="sr-only">Awaiting input</span>
            </>
          )}
        </span>
      )}
    </button>
  );
}
