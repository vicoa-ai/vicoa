import { cn } from '@/lib/utils';

/** `className` sets its length and height; the bar has none of its own. */
export function UsageBar({ pct, className }: { pct: number; className?: string }) {
  const clamped = Math.max(0, Math.min(100, pct));
  return (
    <span aria-hidden className={cn('block overflow-hidden rounded-full bg-foreground/10', className)}>
      <span className="block h-full rounded-full bg-muted-foreground transition-[width] duration-500" style={{ width: `${clamped}%` }} />
    </span>
  );
}
