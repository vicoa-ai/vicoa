'use client';

import { useLayoutEffect, useRef, type HTMLAttributes } from 'react';
import { PANEL_BG } from '@/components/files-git-panel/styles';
import { NO_DRAG } from '@/lib/app-region';
import { useLeaveAnimation } from '@/lib/hooks/use-leave-animation';
import { followAnimations } from '@/lib/layout-motion';

/**
 * The side panel on a window too narrow to dock it: over the page from the
 * right, and a click beside it puts it away. `arrives` is false for one that
 * was open when the page loaded, which is simply there. The rest of the props
 * go to the panel itself.
 *
 * Below dialogs and menus; the terminal layer (z-45) draws a terminal over its
 * box in here, and follows it as it slides. No-drag over the whole window, as
 * the window's drag area ignores stacking: without it the dimmed title bar
 * beside the panel would move the window, not close the panel. The panel's own
 * strip is a drag region again inside.
 */
export function NarrowOverlay({
  arrives,
  onClose,
  ...panelProps
}: { arrives: boolean; onClose: () => void } & HTMLAttributes<HTMLDivElement>) {
  const layerRef = useRef<HTMLDivElement>(null);
  useLeaveAnimation(layerRef);
  const arrivesRef = useRef(arrives);
  useLayoutEffect(() => {
    const animations = layerRef.current?.getAnimations({ subtree: true }) ?? [];
    if (arrivesRef.current) void followAnimations(animations);
    else for (const animation of animations) animation.finish();
  }, []);
  return (
    <div ref={layerRef} className="fixed inset-0 z-40" style={NO_DRAG}>
      <div aria-hidden className="motion-backdrop absolute inset-0 bg-black/30" onClick={onClose} />
      <div
        className="motion-drawer absolute inset-y-0 right-0 flex w-full max-w-[36rem] shadow-xl"
        style={{ backgroundColor: PANEL_BG }}
        {...panelProps}
      />
    </div>
  );
}
