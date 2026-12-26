'use client';

import type { ReactNode } from 'react';
import { useChanged } from '@/lib/hooks/use-changed';
import { cn } from '@/lib/utils';

/** A label that changes in place ("Copy" to "Copied"): the new words slide in.
 *  The words it first renders with are simply there. */
export function TextSwap({ children, className }: { children: string; className?: string }) {
  const changed = useChanged(children);
  return (
    <span key={children} className={cn('inline-block', changed && 'motion-swap-in', className)}>
      {children}
    </span>
  );
}

/** The content under a row of tabs: fades in when `value`, the tab, changes. */
export function ContentSwap({
  value,
  className,
  children,
}: {
  value: string;
  className?: string;
  children: ReactNode;
}) {
  const changed = useChanged(value);
  return (
    <div key={value} className={cn(changed && 'motion-fade-in', className)}>
      {children}
    </div>
  );
}
