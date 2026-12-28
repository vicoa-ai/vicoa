import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

import { buttonVariants } from '@/components/ui/button';
import { TextSwap } from '@/components/ui/swap';
import { cn } from '@/lib/utils';

/** The rows above it: the size of their text, and the column their picture is in. */
const ROWS = {
  agent: { text: 'text-[0.8rem]', picture: 'mr-[7px] h-5 w-4' },
  session: { text: 'text-xs', picture: 'mr-1 h-4 w-2.5' },
} as const;

/** The last row of a cut-off list in the sidebar, drawn like the rows above it. */
export function ShowMoreRow({
  under,
  hiddenCount,
  open,
  onToggle,
  children,
}: {
  under: keyof typeof ROWS;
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
        'flex h-auto w-full justify-between gap-1 px-2 py-1.5 text-left font-normal text-muted-foreground',
        ROWS[under].text,
      )}
    >
      <span className="flex min-w-0 items-center">
        <span className={cn('flex shrink-0 items-center justify-center', ROWS[under].picture)}>
          <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} />
        </span>
        <TextSwap>{open ? 'Show less' : `${hiddenCount} more`}</TextSwap>
      </span>
      {children}
    </button>
  );
}
