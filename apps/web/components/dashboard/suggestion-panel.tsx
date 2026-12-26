'use client';

import type { CSSProperties, ReactNode, Ref } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';

/**
 * The box around a composer's suggestions (`/`, `@`, `#`), the same on every
 * surface. Default: `absolute bottom-full`, the parent must be `relative`. Pass
 * `portal` (with a viewport-coordinate `panelStyle`) to render it `fixed` into a
 * body portal instead, for call sites inside an `overflow` ancestor that would
 * clip it.
 */
export function SuggestionPanel({
  ref,
  portal = false,
  panelStyle,
  children,
}: {
  ref?: Ref<HTMLDivElement>;
  portal?: boolean;
  panelStyle?: CSSProperties;
  children: ReactNode;
}) {
  const opensDown = portal && panelStyle?.top !== undefined;
  const panel = (
    <div
      ref={ref}
      style={portal ? panelStyle : undefined}
      className={cn(
        'motion-menu z-50 max-h-[320px] overflow-y-auto rounded-lg border border-border bg-popover shadow-lg custom-scrollbar',
        opensDown ? '[--motion-origin:top]' : '[--motion-origin:bottom]',
        portal ? 'fixed' : 'absolute bottom-full left-0 right-0 mb-2',
      )}
    >
      {children}
    </div>
  );
  return portal ? createPortal(panel, document.body) : panel;
}
