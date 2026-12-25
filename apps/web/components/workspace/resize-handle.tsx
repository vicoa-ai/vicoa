'use client';

import type { PointerEvent as ReactPointerEvent } from 'react';
import { NO_DRAG } from '@/lib/app-region';
import { cn } from '@/lib/utils';

export function ResizeHandle({
  row,
  onPointerDown,
}: {
  row: boolean;
  onPointerDown: (event: ReactPointerEvent) => void;
}) {
  return (
    <div
      role="separator"
      aria-orientation={row ? 'vertical' : 'horizontal'}
      aria-label="Resize"
      onPointerDown={onPointerDown}
      // Above the keep-alive terminal layer (z-45), below dialogs.
      className={cn(
        "relative z-[46] shrink-0 bg-border transition-colors hover:bg-muted-foreground/60 before:absolute before:content-['']",
        row
          ? 'w-px cursor-col-resize before:inset-y-0 before:-left-1 before:-right-1'
          : 'h-px cursor-row-resize before:inset-x-0 before:-top-1 before:-bottom-1',
      )}
      style={NO_DRAG}
    />
  );
}
