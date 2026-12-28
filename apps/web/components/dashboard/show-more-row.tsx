import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

import { buttonVariants } from '@/components/ui/button';
import { TextSwap } from '@/components/ui/swap';
import { cn } from '@/lib/utils';

/** The width of the picture in front of a row, and the room after it. */
const PICTURE_COLUMN = {
  agent: 'mr-[7px] w-4',
  session: 'mr-1 w-2.5',
} as const;

/** The last row of a cut-off list in the sidebar, drawn like the rows above it. */
export function ShowMoreRow({
  under,
  hiddenCount,
  open,
  onToggle,
  children,
}: {
  under: keyof typeof PICTURE_COLUMN;
  hiddenCount: number;
  open: boolean;
  onToggle: () => void;
  /** At the right end: what goes on in the hidden rows. */
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className={cn(
        buttonVariants({ variant: 'subtle' }),
        'flex h-auto w-full justify-between gap-1 px-2 py-1.5 text-left text-xs font-normal text-muted-foreground',
      )}
    >
      <span className="flex min-w-0 items-center">
        <span className={cn('flex h-4 shrink-0 items-center justify-center', PICTURE_COLUMN[under])}>
          <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} />
        </span>
        <TextSwap>{open ? 'Show less' : `${hiddenCount} more`}</TextSwap>
      </span>
      {children}
    </button>
  );
}
