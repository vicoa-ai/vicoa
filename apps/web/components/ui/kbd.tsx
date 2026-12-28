import type * as React from 'react';
import { isMacPlatform, joinKeycaps } from '@/lib/desktop-shortcuts';
import { cn } from '@/lib/utils';

/**
 * The whole chord in one chip, never a box per key. A neutral tint of whatever
 * it sits on rather than the muted fill, which all but disappears on the dark
 * theme's sidebar and menus.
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
