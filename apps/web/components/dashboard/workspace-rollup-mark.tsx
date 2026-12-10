'use client';

import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import { formatSidebarTime } from '@/components/dashboard/session-display';
import type { RollupSession, WorkspaceRollup } from '@/lib/workspace/rollup';

/**
 * The right end of a collapsed workspace row in the sidebar: the working
 * spinner, the blue "awaiting input" dot, both, or else when the row last
 * moved, drawn as a session row draws them. It sits over the row's "+" and ⋯
 * (`absolute`, so the row's header keeps its layout) and fades out while the
 * row is hovered or holds focus, so those take its place. The row header must
 * be `relative` and the `group/label` it fades with.
 */
export function WorkspaceRollupMark({ rollup }: { rollup: WorkspaceRollup<RollupSession> }) {
  const time = !rollup.working && !rollup.unread && rollup.latest ? formatSidebarTime(rollup.latest) : null;
  if (!rollup.working && !rollup.unread && !time) return null;
  return (
    <span className="pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1.5 transition-opacity group-focus-within/label:opacity-0 group-hover/label:opacity-0">
      {rollup.working && (
        <>
          <WorkingSpinner className="text-muted-foreground" />
          <span className="sr-only">Working</span>
        </>
      )}
      {rollup.unread && (
        <>
          <span className="h-2 w-2 rounded-full bg-sky-400" aria-hidden />
          <span className="sr-only">Awaiting input</span>
        </>
      )}
      {time && <span className="text-[10px] text-muted-foreground">{time}</span>}
    </span>
  );
}
