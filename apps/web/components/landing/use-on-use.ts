import { useRef, type PointerEvent, type TouchEvent } from 'react';

const SWIPE_PX = 8;

/**
 * Props that call `use` when someone works a self-playing demo. Scrolling the page by
 * finger fires `pointerdown` on it too, so touch counts from a tap or a sideways swipe.
 */
export function useOnUse(use: () => void) {
  const from = useRef({ x: 0, y: 0 });
  return {
    onPointerDownCapture: (e: PointerEvent) => {
      if (e.pointerType !== 'touch') use();
    },
    onTouchStartCapture: (e: TouchEvent) => {
      from.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    },
    onTouchMoveCapture: (e: TouchEvent) => {
      const across = Math.abs(e.touches[0].clientX - from.current.x);
      const down = Math.abs(e.touches[0].clientY - from.current.y);
      if (across > SWIPE_PX && across > down) use();
    },
    onClickCapture: use,
    onKeyDownCapture: use,
  };
}
