'use client';

import { useLayoutEffect, type RefObject } from 'react';
import { onLayoutHold } from '@/lib/layout-motion';

const HELD = ['position', 'width', 'height', 'top', 'bottom', 'left', 'will-change', '--hold-shift'];

/**
 * Lays a box out once while the panels around it slide, at the size it ends up
 * with, instead of on every frame. `start` keeps it against its parent's top
 * left; `center` keeps its middle on its parent's middle and its foot on its
 * parent's foot, which is where a chat's column and its message box sit. What
 * belongs at an edge in there says so with `data-edge` (`start` or `end`) and
 * stays at the parent's.
 *
 * The box must fill its parent and take no `style` of its own.
 */
export function useLayoutHold(ref: RefObject<HTMLElement | null>, align: 'start' | 'center'): void {
  useLayoutEffect(
    () =>
      onLayoutHold(() => {
        const box = ref.current;
        const parent = box?.parentElement;
        const width = box?.offsetWidth ?? 0;
        const height = box?.offsetHeight ?? 0;
        return () => {
          if (!box || !parent || width === 0) return () => {};
          Object.assign(box.style, {
            position: 'absolute',
            width: `${width}px`,
            height: `${height}px`,
            willChange: 'transform',
            ...(align === 'center' ? { left: `calc(50% - ${width / 2}px)`, bottom: '0px' } : { left: '0px', top: '0px' }),
          });
          box.dataset.held = align;
          // How far the box sticks out on each side of its parent, frame by frame.
          box.style.setProperty('--hold-shift', `calc((${width}px - 100cqw) / 2)`);
          parent.style.overflow = 'hidden';
          parent.style.containerType = 'inline-size';
          return () => {
            for (const property of HELD) box.style.removeProperty(property);
            delete box.dataset.held;
            parent.style.removeProperty('overflow');
            parent.style.removeProperty('container-type');
          };
        };
      }),
    [ref, align],
  );
}
