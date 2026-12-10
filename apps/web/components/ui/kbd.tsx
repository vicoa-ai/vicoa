import type * as React from 'react';
import { isMacPlatform, joinKeycaps } from '@/lib/desktop-shortcuts';
import { cn } from '@/lib/utils';

/**
 * A keyboard shortcut as the app draws it: the whole chord in one soft chip,
 * never a box per key. A neutral tint of whatever it sits on rather than the
 * muted fill, which reads blue on the dark theme's grey menus.
 *
 * Pass the chord's `keys` (`comboKeycaps`): macOS glyphs (⌘ ⇧ F) sit a hair
 * apart so they don't run together, and elsewhere they join with '+'
 * (`Ctrl+Shift+F`), which spaces them already. A plain word (`esc`) goes in
 * as children.
 */
export function Kbd({ keys, className, children, ...props }: React.ComponentProps<'kbd'> & { keys?: string[] }) {
  const parts = keys ? (isMacPlatform() ? keys : [joinKeycaps(keys)]) : null;
  return (
    <kbd
      className={cn(
        'inline-flex shrink-0 items-center gap-[3px] rounded bg-foreground/[0.06] px-1.5 py-0.5 font-sans text-[10px] font-normal leading-none text-muted-foreground',
        className,
      )}
      {...props}
    >
      {parts ? parts.map((part, index) => <span key={index}>{part}</span>) : children}
    </kbd>
  );
}
