'use client';

import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import type { RollupSession, WorkspaceRollup } from '@/lib/workspace/rollup';

/** What the sessions behind a folded row are doing, and how many they are. The
 *  count keeps a column apart from the dot, so it never reads as an unread
 *  count, and lines up from row to row. */
export function RollupMarks({ rollup }: { rollup: WorkspaceRollup<RollupSession> }) {
  const { count, working, unread } = rollup;
  const countLabel = count === 1 ? '1 session' : `${count} sessions`;
  return (
    <>
      {/* As wide as the spinner, whatever it holds, so the dots line up. */}
      <span className="flex min-w-3.5 items-center justify-end gap-1.5">
        {working && (
          <>
            <WorkingSpinner className="text-muted-foreground" />
            <span className="sr-only">Working</span>
          </>
        )}
        {unread && (
          <>
            <span className="h-2 w-2 rounded-full bg-sky-400" aria-hidden />
            <span className="sr-only">Awaiting input</span>
          </>
        )}
      </span>
      {/* Two digits wide, right-aligned: a 12 keeps the dot where a 3 has it. */}
      {count > 0 && (
        <span className="min-w-3 text-right text-[10px] tabular-nums text-muted-foreground/60">
          <span aria-hidden>{count}</span>
          <span className="sr-only">{countLabel}</span>
        </span>
      )}
    </>
  );
}

/**
 * Fades on hover and keyboard focus only (`focus-visible`), the two cases
 * where the "+" and ⋯ under it show: fading on a click's focus left the row's
 * end blank. The row header must be `relative` and the `group/label` it fades
 * with.
 */
export function WorkspaceRollupMark({ rollup }: { rollup: WorkspaceRollup<RollupSession> }) {
  if (!rollup.working && !rollup.unread && rollup.count <= 0) return null;
  return (
    <span className="pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1.5 transition-opacity group-hover/label:opacity-0 group-has-[:focus-visible]/label:opacity-0">
      <RollupMarks rollup={rollup} />
    </span>
  );
}
