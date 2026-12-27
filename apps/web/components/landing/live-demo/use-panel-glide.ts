import { useLayoutEffect, useRef, type RefObject } from 'react';

const GLIDE: KeyframeAnimationOptions = { duration: 500, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' };

/**
 * The side panel takes or gives up its room in one step, and what that moved
 * glides over with `transform`. A width that changes on every frame would count
 * each of them as layout shift (CLS).
 *
 * `data-glide` names what an element stands by: the panel's `edge`, or the
 * `middle` of the chat, which goes half as far.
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
