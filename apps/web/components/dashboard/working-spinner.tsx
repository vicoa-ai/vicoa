import { cn } from '@/lib/utils';

/**
 * The "working" mark beside a busy session: a faint ring with a quarter arc
 * turning round it. It sits at the right end of a row, where the blue
 * "awaiting input" dot and the time go, so the left keeps the agent's mark.
 * Drawn in the current text colour.
 */
export function WorkingSpinner({ size = 12, className }: { size?: number; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      // Inline, not the width/height attributes: a button sizes every icon
      // inside it unless one carries a size class.
      style={{ width: size, height: size }}
      fill="none"
      className={cn('block shrink-0 animate-spin motion-reduce:animate-none', className)}
    >
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2" />
      <path d="M8 2a6 6 0 0 1 6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
