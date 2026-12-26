import type { SVGProps } from 'react';
import { cn } from '@/lib/utils';

/** The check of a thing just done: it draws itself on arrival. A list that is
 *  merely ticked keeps lucide's still `Check`. */
export function DrawnCheck({ className, strokeWidth = 2, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={cn('size-4', className)}
      {...props}
    >
      <path d="M4 12l5 5L20 6" pathLength={1} className="motion-draw-in" />
    </svg>
  );
}
