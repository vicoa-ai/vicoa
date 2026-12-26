'use client';

import { useLayoutEffect, useRef, type RefObject } from 'react';
import { motionTiming } from '@/lib/layout-motion';

/**
 * Fades a box in again when `value` changes: a list redrawn as a tree, a diff
 * redrawn side by side. The box and what it holds stay mounted, unlike with
 * `<ContentSwap>`, so scroll, open rows and a half-typed message survive.
 * Nothing plays on the way to `null`, only on the way back: a skeleton.
 */
export function useFadeOnChange(ref: RefObject<HTMLElement | null>, value: string | null): void {
  const lastRef = useRef(value);
  // What changes in a box's first two frames is still its arrival: a saved
  // choice being read, a width being measured.
  const arrivedRef = useRef(false);
  useLayoutEffect(() => {
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        arrivedRef.current = true;
      });
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  useLayoutEffect(() => {
    if (lastRef.current === value) return;
    lastRef.current = value;
    if (value === null || !arrivedRef.current) return;
    ref.current?.animate([{ opacity: 0 }, { opacity: 1 }], motionTiming('slide'));
  }, [ref, value]);
}
