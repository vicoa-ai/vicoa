'use client';

import { useRef, type HTMLAttributes } from 'react';
import { PANEL_BG } from '@/components/files-git-panel/styles';
import { NO_DRAG } from '@/lib/app-region';
import { useLeaveAnimation } from '@/lib/hooks/use-leave-animation';

/**
 * The side panel on a window too narrow to dock it: over the page from the
 * right, and a click beside it puts it away. The rest of the props go to the
 * panel itself.
 *
 * Below dialogs and menus; the terminal layer (z-45) draws a terminal over its
 * box in here. That layer measures the box, so the panel fades and never
 * slides. No-drag over the whole window, as the window's drag area ignores
 * stacking: without it the dimmed title bar beside the panel would move the
 * window, not close the panel. The panel's own strip is a drag region again
 * inside.
 */
export function NarrowOverlay({ onClose, ...panelProps }: { onClose: () => void } & HTMLAttributes<HTMLDivElement>) {
  const layerRef = useRef<HTMLDivElement>(null);
  useLeaveAnimation(layerRef);
  return (
    <div ref={layerRef} className="fixed inset-0 z-40" style={NO_DRAG}>
      <div aria-hidden className="motion-backdrop absolute inset-0 bg-black/30" onClick={onClose} />
      <div
        className="motion-backdrop absolute inset-y-0 right-0 flex w-full max-w-[36rem] shadow-xl"
        style={{ backgroundColor: PANEL_BG }}
        {...panelProps}
      />
    </div>
  );
}
