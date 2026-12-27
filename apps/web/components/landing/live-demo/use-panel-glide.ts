import { useLayoutEffect, useRef, type RefObject } from 'react';

const GLIDE: KeyframeAnimationOptions = { duration: 500, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' };

/**
 * Glides what the side panel moved with `transform`: animating its width would
 * count every frame as layout shift (CLS). `data-glide="edge"` moves with the
 * panel; `"middle"` is centred beside it and moves half as far.
 */
export function usePanelGlide(ref: RefObject<HTMLElement | null>, panelKey: string): void {
  const room = useRef<number | null>(null);
  useLayoutEffect(() => {
    const before = room.current;
    const root = ref.current;
    const panel = root?.querySelector<HTMLElement>('[data-panel-room]');
    room.current = panel ? panel.offsetWidth : null;
    if (!root || before === null || room.current === null || before === room.current) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const change = room.current - before;
    for (const part of root.querySelectorAll<HTMLElement>('[data-glide]')) {
      const underway = new DOMMatrix(getComputedStyle(part).transform).m41;
      const from = underway + (part.dataset.glide === 'middle' ? change / 2 : change);
      part.animate({ transform: [`translateX(${from}px)`, 'none'] }, GLIDE);
    }
    // On the way the chat may pass under the panel, but not over the sidebar.
    const clip = 'inset(0 -100vw 0 0)';
    root.querySelector('[data-glide-clip]')?.animate({ clipPath: [clip, clip] }, GLIDE);
  }, [ref, panelKey]);
}
