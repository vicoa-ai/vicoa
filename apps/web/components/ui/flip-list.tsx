'use client';

import type { ReactNode, RefObject } from 'react';
import { BeforeChange } from '@/components/ui/before-change';
import { motionTiming } from '@/lib/layout-motion';

const FLIP = 'flip';
/** More rows than this are redrawn as they are: measuring them all would cost
 *  the frame the motion needs. */
export const FLIP_MAX_ROWS = 400;

type Places = Map<string, { left: number; top: number }>;

/** A name can be on two rows (a file with only some of its changes staged):
 *  the first of each stays the first. */
function rowsIn(list: HTMLElement | null): { row: HTMLElement; name: string }[] {
  const times = new Map<string, number>();
  return [...(list?.querySelectorAll<HTMLElement>('[data-flip]') ?? [])].map((row) => {
    const name = row.dataset.flip ?? '';
    const nth = times.get(name) ?? 0;
    times.set(name, nth + 1);
    return { row, name: `${nth}:${name}` };
  });
}

function readPlaces(list: HTMLElement | null): Places {
  const places: Places = new Map();
  for (const { row, name } of rowsIn(list)) {
    const { left, top, width } = row.getBoundingClientRect();
    if (width > 0) places.set(name, { left, top });
  }
  return places;
}

function stopFlip(row: HTMLElement): void {
  for (const animation of row.getAnimations()) if (animation.id === FLIP) animation.cancel();
}

/**
 * Rows that glide to their new places when others come and go, and new ones
 * that fade in. Each row says who it is with `data-flip`; `order` changes when
 * the rows do. Not for a virtualized list, which places its rows itself.
 */
export function FlipList({
  listRef,
  order,
  when,
  children,
}: {
  listRef: RefObject<HTMLElement | null>;
  order: string;
  /** Asked as the rows change: false leaves this change without motion. */
  when?: () => boolean;
  children: ReactNode;
}) {
  const play = (before: Places) => {
    const list = listRef.current;
    if (!list || before.size === 0 || (when && !when())) return;
    const rows = rowsIn(list);
    if (rows.length > FLIP_MAX_ROWS) return;
    for (const { row } of rows) stopFlip(row);
    const view = list.getBoundingClientRect();
    const seen = (top: number) => top > view.top - view.height && top < view.bottom;
    const moves = rows.flatMap(({ row, name }): { row: HTMLElement; from: Keyframe }[] => {
      const now = row.getBoundingClientRect();
      const was = before.get(name);
      if (!seen(now.top) && !(was && seen(was.top))) return [];
      if (!was) return [{ row, from: { opacity: 0 } }];
      const [x, y] = [was.left - now.left, was.top - now.top];
      return Math.abs(x) + Math.abs(y) < 1 ? [] : [{ row, from: { transform: `translate(${x}px, ${y}px)` } }];
    });
    for (const { row, from } of moves) row.animate([from, {}], { id: FLIP, ...motionTiming('slide') });
  };
  return (
    <BeforeChange of={order} read={() => readPlaces(listRef.current)} play={play}>
      {children}
    </BeforeChange>
  );
}
