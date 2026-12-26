import { useLayoutEffect, useRef } from 'react';
import { motionTiming } from '@/lib/layout-motion';
import type { ChatLane } from '@/lib/session-summary';

const GLIDE = 'lane';
const FULL: ChatLane = { left: 0, right: 0 };

/** How far a part of the chat stood from its new place, by what it is held to. */
export function laneOffset(part: string | undefined, from: ChatLane, to: ChatLane): number {
  if (part === 'start') return from.left - to.left;
  if (part === 'end') return to.right - from.right;
  return (from.left - from.right - (to.left - to.right)) / 2;
}

/**
 * Glides the chat over when its lane changes, instead of having it jump aside
 * for the summary card. The page is laid out for the new lane at once and only
 * its parts move: the transcript, and whatever says with `data-lane` which
 * side of the lane it keeps to (`start`, `center`, `end`).
 */
export function useLaneGlide(column: HTMLElement | null, lane: ChatLane | null, timing: 'panel-in' | 'panel-out' | null): void {
  const laneRef = useRef(lane);
  useLayoutEffect(() => {
    const from = laneRef.current ?? FULL;
    const to = lane ?? FULL;
    laneRef.current = lane;
    if (!column || timing === null || from === to) return;

    const scroller = column.querySelector<HTMLElement>('[data-virtuoso-scroller]');
    const parts = [...column.querySelectorAll<HTMLElement>('[data-lane], [data-virtuoso-scroller] > *')];
    const glides = parts.map((el) => {
      const running = el.getAnimations().filter((animation) => animation.id === GLIDE);
      const partWay = running.length > 0 ? new DOMMatrix(getComputedStyle(el).transform).m41 : 0;
      for (const animation of running) animation.cancel();
      const offset = laneOffset(el.dataset.lane, from, to) + partWay;
      return el.animate([{ transform: `translateX(${offset}px)` }, { transform: 'none' }], { id: GLIDE, ...motionTiming(timing) });
    });

    // Rows on their way in from the right must not give the list a sideways scroll.
    if (scroller) scroller.style.overflowX = 'hidden';
    void Promise.allSettled(glides.map((glide) => glide.finished)).then((ends) => {
      if (ends.every((end) => end.status === 'fulfilled')) scroller?.style.removeProperty('overflow-x');
    });
  }, [column, lane, timing]);
}
