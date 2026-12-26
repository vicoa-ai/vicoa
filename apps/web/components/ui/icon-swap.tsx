'use client';

import type { ReactNode } from 'react';
import { useChanged } from '@/lib/hooks/use-changed';
import { cn } from '@/lib/utils';

/** Two icons sharing one slot: `to` takes the place of `from` while `active`. */
export function IconSwap({
  active,
  from,
  to,
  className,
}: {
  active: boolean;
  from: ReactNode;
  to: ReactNode;
  className?: string;
}) {
  return (
    <span aria-hidden data-icon data-active={active} className={cn('motion-icon-swap', className)}>
      {from}
      {to}
    </span>
  );
}

/** One icon out of several, picked by `state` (send, stop, sending): the new one
 *  pops into the slot. */
export function StateIcon({
  state,
  className,
  children,
}: {
  state: string;
  className?: string;
  children: ReactNode;
}) {
  const changed = useChanged(state);
  return (
    <span
      key={state}
      aria-hidden
      data-icon
      className={cn('grid shrink-0 place-items-center', changed && 'motion-pop-in', className)}
    >
      {children}
    </span>
  );
}
