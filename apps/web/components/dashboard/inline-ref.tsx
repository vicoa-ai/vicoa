'use client';

import type { ReactNode } from 'react';

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { startMentionDrag } from '@/lib/mention-drag';
import { cn } from '@/lib/utils';

/**
 * The underline a file, link or `#` reference in chat text shows on hover.
 * It is always drawn, transparent until the `group/ref` around it is hovered
 * or focused, so showing it never moves the line.
 */
export const INLINE_REF_UNDERLINE =
  'underline decoration-transparent decoration-1 underline-offset-[0.2em] transition-colors group-hover/ref:decoration-current group-focus-visible/ref:decoration-current';

/** The same underline for a link that is its own hover target. */
export const INLINE_LINK_CLASS =
  'text-reference underline decoration-transparent decoration-1 underline-offset-[0.2em] transition-colors hover:decoration-current focus-visible:decoration-current select-text';

/** Where the icon of a file or reference sits in a line of text. Inline
 *  boxes only: a flex row there would copy as a line of its own.
 *  `overflow-hidden` puts the baseline at the bottom edge whatever the icon is;
 *  0.31em is the mean of half Geist's cap height and half its x-height. */
export const INLINE_REF_ICON_SLOT =
  'mr-1 inline-block size-3.5 overflow-hidden align-[calc(0.31em-0.4375rem)]';

const PATH_FONT_FAMILY = 'var(--font-geist-mono), ui-monospace, SFMono-Regular, Menlo, monospace';

export function PathTooltip({ path, children }: { path: string; children: ReactNode }) {
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent
          side="top"
          sideOffset={4}
          className="max-w-[min(90vw,30rem)] px-2 py-1 text-[11px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]"
          style={{ fontFamily: PATH_FONT_FAMILY }}
        >
          {path}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * The span drawing a reference or file in chat text. With `dragText`, it drags
 * onto a composer as that text: a press on it then drags rather than starting
 * a text selection (lib/text-selection), and held with Option (Alt) it selects
 * as before.
 */
export function MentionSpan({
  dragText,
  className,
  title,
  children,
}: {
  dragText?: string;
  className: string;
  title?: string;
  children: ReactNode;
}) {
  if (!dragText) {
    return (
      <span className={className} title={title}>
        {children}
      </span>
    );
  }
  return (
    <span
      draggable
      // Chromium leaves a draggable element's text out of a selection that
      // crosses it unless the element is selectable explicitly.
      className={cn(className, 'select-text')}
      title={title}
      onPointerDown={(event) => {
        event.currentTarget.draggable = !event.altKey;
      }}
      onDragStart={(event) => {
        event.stopPropagation();
        startMentionDrag(event.dataTransfer, dragText);
      }}
    >
      {children}
    </span>
  );
}
