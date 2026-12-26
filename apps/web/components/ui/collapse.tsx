'use client';

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { collapsePhaseFor, settledCollapsePhase, type CollapsePhase } from '@/lib/collapse-phase';
import { cn } from '@/lib/utils';

/**
 * A section that grows open and folds shut. Closed, it renders nothing, so it
 * can replace `{open && …}` as is; a section that is open on first render is
 * simply there. Pass a function as children when they are costly to build: it is
 * not called while the section is closed.
 *
 * Not for rows of a virtualized list (the transcript, the file tree): those are
 * measured on every height change. Fade the new content in there instead.
 */
export function Collapse({
  open,
  className,
  children,
}: {
  open: boolean;
  className?: string;
  children: ReactNode | (() => ReactNode);
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<CollapsePhase>(open ? 'open' : 'closed');
  const next = collapsePhaseFor(phase, open);
  if (next !== phase) setPhase(next);

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || settledCollapsePhase(phase) === phase) return;
    let stale = false;
    // Asked of the browser rather than a timer: with no transition running
    // (reduced motion, a hidden parent) this settles straight away.
    void Promise.allSettled(node.getAnimations().map((animation) => animation.finished)).then(() => {
      if (!stale) setPhase(settledCollapsePhase);
    });
    return () => {
      stale = true;
    };
  }, [phase]);

  if (phase === 'closed') return null;
  return (
    <div ref={ref} data-phase={phase} className={cn('motion-collapse', className)}>
      <div>{typeof children === 'function' ? children() : children}</div>
    </div>
  );
}
