'use client';

import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import type { RollupSession, WorkspaceRollup } from '@/lib/workspace/rollup';

/**
 * The right end of a collapsed workspace row in the sidebar: the working
 * spinner and the blue "awaiting input" dot, drawn as a session row draws
 * them, then how many sessions the row holds (the rows it shows expanded), so
 * chats closed out of view are not forgotten.
 *
 * Two columns: the count sits flush right, where a session row's time is,
 * and the status keeps a slot of its own to its left even when empty, set
 * apart so a number never reads as the dot's unread count. Both columns then
 * line up from row to row, dot or no dot.
 *
 * It sits over the row's "+" and ⋯ (`absolute`, so the row's header keeps its
 * layout) and fades out while the row is hovered or a key has moved focus into
 * it, so those take its place. Focus left by a click (on the arrow, say) does
 * not count: the "+" and ⋯ only show on hover or their own keyboard focus, so
 * hiding the mark then left the row's end blank. The row header must be
 * `relative` and the `group/label` it fades with.
 */
export function WorkspaceRollupMark({ rollup }: { rollup: WorkspaceRollup<RollupSession> }) {
  const { count, working, unread } = rollup;
  if (!working && !unread && count <= 0) return null;
  const countLabel = count === 1 ? '1 session' : `${count} sessions`;
  return (
    <span className="pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1.5 transition-opacity group-hover/label:opacity-0 group-has-[:focus-visible]/label:opacity-0">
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
    </span>
  );
}
