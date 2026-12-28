'use client';

import { useLayoutEffect, useRef } from 'react';
import { cn } from '@/lib/utils';

export const ACTIVE_TAB = '[aria-selected="true"], [aria-checked="true"], [aria-pressed="true"]';

/**
 * The mark that slides to the selected tab. Render it as the first child of the
 * tab row (which must be `relative`) and style the mark with `className`: an
 * underline (`bottom-0 h-0.5`) or a pill (`inset-y-1 rounded-md`). It reads the
 * selected tab from its ARIA state, and `value` tells it when to look again. The
 * row carries `data-marked` once the mark is in place.
 */
export function TabIndicator({ value, className }: { value: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const mark = ref.current;
    const row = mark?.parentElement;
    if (!mark || !row) return;

    const place = () => {
      const tab = row.querySelector<HTMLElement>(ACTIVE_TAB);
      if (tab) {
        mark.style.translate = `${tab.offsetLeft}px 0`;
        mark.style.width = `${tab.offsetWidth}px`;
      }
      // Last: shown before it is placed, it would slide in from the row's start.
      mark.hidden = !tab;
      row.toggleAttribute('data-marked', !!tab);
    };
    place();

    // Labels change width when the font loads or the dialog around them resizes.
    const observer = new ResizeObserver(place);
    for (const child of row.children) if (child !== mark) observer.observe(child);
    return () => observer.disconnect();
  }, [value]);

  return (
    <span
      ref={ref}
      aria-hidden
      hidden
      className={cn('motion-tab-indicator pointer-events-none absolute left-0', className)}
    />
  );
}
