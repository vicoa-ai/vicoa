'use client';

import { useEffect, useState, type CSSProperties, type RefObject } from 'react';
import { onLayoutFrame } from '@/lib/layout-motion';

function clipInset(box: DOMRect, clip: DOMRect): string {
  const sides = [clip.top - box.top, box.right - clip.right, box.bottom - clip.bottom, clip.left - box.left];
  return sides.some((side) => side > 0) ? `inset(${sides.map((side) => `${Math.max(0, side)}px`).join(' ')})` : 'none';
}

/**
 * Lays an element over `box`, wherever in the page that is, and hides it while
 * there is none. For what must not leave the DOM or move in it (a shell, a web
 * page): its box can go and come back in another place, the element stays put.
 * `tick` is any value that changes when the box may have moved without resizing.
 */
export function useBoxOverlay(
  ref: RefObject<HTMLElement | null>,
  box: HTMLElement | null,
  tick: number,
): CSSProperties {
  const [rect, setRect] = useState<{ top: number; left: number; width: number; height: number } | null>(null);

  // While a panel slides, what lies over it moves along: written straight to
  // the node, as state would land a frame late.
  useEffect(() => {
    if (box === null) return;
    return onLayoutFrame(() => {
      const node = ref.current;
      if (!node) return;
      const at = box.getBoundingClientRect();
      const clip = box.closest('[data-pane]')?.getBoundingClientRect() ?? at;
      Object.assign(node.style, {
        top: `${at.top}px`,
        left: `${at.left}px`,
        width: `${at.width}px`,
        height: `${at.height}px`,
        clipPath: clipInset(at, clip),
      });
    });
  }, [ref, box]);

  useEffect(() => {
    if (box === null) {
      setRect(null);
      return;
    }
    const update = () => {
      const r = box.getBoundingClientRect();
      setRect((prev) =>
        prev && prev.top === r.top && prev.left === r.left && prev.width === r.width && prev.height === r.height
          ? prev
          : { top: r.top, left: r.left, width: r.width, height: r.height },
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(box);
    window.addEventListener('resize', update);
    // Capture-phase scroll: the box can move without resizing (e.g. a
    // scrollable ancestor); rare in the panel, cheap to cover.
    window.addEventListener('scroll', update, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [box, tick]);

  if (box === null || rect === null) return { display: 'none' };
  // Above the overlay-mode panel (z-40), below menus and dialogs (z-50).
  return { position: 'fixed', ...rect, zIndex: 45 };
}
