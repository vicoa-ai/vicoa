import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * A row that has just joined a list (`on`, from `useArrivals`): it makes room
 * for itself, pushing down what is below. Any other row is only itself, with
 * nothing around it. In a list with space between its rows, `className` sets
 * `--motion-gap` to that space.
 */
export function Arrival({
  on,
  className,
  children,
}: {
  on: boolean;
  className?: string;
  children: ReactNode;
}) {
  if (!on) return <>{children}</>;
  return (
    <div className={cn('motion-grow-in', className)}>
      <div>{children}</div>
    </div>
  );
}
