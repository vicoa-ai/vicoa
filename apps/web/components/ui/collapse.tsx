'use client';

import { useRef, useState, type ReactNode } from 'react';
import { useCollapsePhase } from '@/lib/hooks/use-collapse-phase';
import { cn } from '@/lib/utils';

/**
 * A section that grows open and folds shut. Closed, it renders nothing, so it
 * can replace `{open && …}` as is; a section that is open on first render is
 * simply there. Pass a function as children when they are costly to build: it is
 * not called while the section is closed. `axis="x"` is for something in a row,
 * which makes room for it sideways.
 *
 * Not for rows of a virtualized list (the transcript): those are measured on
 * every height change. Fade the new content in there instead.
 */
export function Collapse({
  open,
  axis = 'y',
  instant = false,
  loose = false,
  className,
  children,
}: {
  open: boolean;
  axis?: 'x' | 'y';
  /** Opened or shut by something other than the reader's own click. */
  instant?: boolean;
  /** Lets what sticks out of its content (a chip's remove button) show while
   *  it moves. */
  loose?: boolean;
  className?: string;
  children: ReactNode | (() => ReactNode);
}) {
  const ref = useRef<HTMLDivElement>(null);
  const phase = useCollapsePhase(ref, open, instant);
  if (phase === 'closed') return null;
  return (
    <div
      ref={ref}
      data-phase={phase}
      data-axis={axis}
      data-loose={loose || undefined}
      className={cn('motion-collapse', className)}
    >
      <div>{typeof children === 'function' ? children() : children}</div>
    </div>
  );
}

/** A `<Collapse>` that is open while there is a `value`, and folds shut still
 *  showing the last one: a banner, an error line. */
export function CollapseOf<Value>({
  value,
  axis,
  className,
  children,
}: {
  value: Value | null | undefined;
  axis?: 'x' | 'y';
  className?: string;
  children: (value: Value) => ReactNode;
}) {
  const [last, setLast] = useState(value);
  const has = value !== null && value !== undefined;
  if (has && value !== last) setLast(value);
  const shown = has ? value : last;
  return (
    <Collapse open={has} axis={axis} className={className}>
      {() => (shown !== null && shown !== undefined ? children(shown) : null)}
    </Collapse>
  );
}
