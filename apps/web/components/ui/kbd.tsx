import type * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * A keyboard shortcut as the app draws it: the whole chord in one soft chip
 * (`⌘⇧F`, `Ctrl+Shift+F` from `comboInline`, or a lone `esc`), never a box per
 * key. A neutral tint of whatever it sits on rather than the muted fill, which
 * reads blue on the dark theme's grey menus.
 */
export function Kbd({ className, ...props }: React.ComponentProps<'kbd'>) {
  return (
    <kbd
      className={cn(
        'shrink-0 rounded bg-foreground/[0.06] px-1.5 py-0.5 font-sans text-[10px] font-normal leading-none text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}
