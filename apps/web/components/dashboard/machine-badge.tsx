import { cn } from '@/lib/utils';

/**
 * The machine a sidebar row belongs to, as a small muted pill. Shown only on
 * the rows of a project whose sessions ran on more than one machine, where two
 * "main" checkouts or two sessions would otherwise look alike.
 */
export function MachineBadge({ label, className }: { label: string; className?: string }) {
  return (
    <span
      title={`On ${label}`}
      className={cn(
        'max-w-[7rem] shrink-0 truncate rounded border border-border/60 px-1 text-[9px] leading-4 text-muted-foreground/60',
        className,
      )}
    >
      {label}
    </span>
  );
}
