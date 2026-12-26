'use client';

import type { ReactNode, RefObject } from 'react';
import { BeforeChange } from '@/components/ui/before-change';
import { changedPlaces } from '@/lib/changed-places';
import { motionTiming } from '@/lib/layout-motion';

const FLIP = 'flip';
/** More rows than this are redrawn as they are: measuring them all would cost
 *  the frame the motion needs. */
export const FLIP_MAX_ROWS = 400;

/** For `useSortable`'s `animateLayoutChanges` in a `<FlipList>`, which already
 *  moves the rows. */
export const NO_LAYOUT_ANIMATION = () => false;

type Place = { left: number; top: number; box: string | undefined; held: boolean };
type Places = Map<string, Place>;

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

function placeOf(row: HTMLElement, rect: DOMRect): Place {
  return {
    left: rect.left,
    top: rect.top,
    box: row.closest<HTMLElement>('[data-flip-box]')?.dataset.flipBox,
    held: row.dataset.flipHeld !== undefined,
  };
}

function readPlaces(list: HTMLElement | null): Places {
  const places: Places = new Map();
  for (const { row, name } of rowsIn(list)) {
    const rect = row.getBoundingClientRect();
    if (rect.width > 0) places.set(name, placeOf(row, rect));
  }
  return places;
}

function clippingBoxOf(list: HTMLElement): DOMRect {
  for (let box: HTMLElement | null = list; box; box = box.parentElement) {
    if (getComputedStyle(box).overflowY !== 'visible') return box.getBoundingClientRect();
  }
  return document.documentElement.getBoundingClientRect();
}

function stopFlip(row: HTMLElement): void {
  for (const animation of row.getAnimations()) if (animation.id === FLIP) animation.cancel();
}

/** A box that scrolls would cut a row off on its way out, so a copy makes the
 *  trip over the page while the row waits unseen in its new box. */
function carry(list: HTMLElement, row: HTMLElement, was: Place, now: DOMRect): void {
  const copy = row.cloneNode(true);
  if (!(copy instanceof HTMLElement)) return;
  copy.removeAttribute('data-flip');
  copy.setAttribute('aria-hidden', 'true');
  copy.dataset.flying = '';
  copy.inert = true;
  Object.assign(copy.style, { width: `${now.width}px`, height: `${now.height}px`, left: '0px', top: '0px' });
  list.append(copy);
  const origin = copy.getBoundingClientRect();
  const at = (place: { left: number; top: number }) => ({
    transform: `translate(${place.left - origin.left}px, ${place.top - origin.top}px)`,
  });
  const timing = { id: FLIP, ...motionTiming('slide') };
  const flight = copy.animate([at(was), at(now)], timing);
  row.animate({ opacity: [0, 0] }, timing);
  const land = () => copy.remove();
  flight.finished.then(land, land);
}

/**
 * Rows that glide to their new places when others come and go, and new ones
 * that fade in. Each row says who it is with `data-flip`; `order` changes when
 * the rows do. Not for a virtualized list, which places its rows itself.
 *
 * Rows in several boxes that scroll on their own (a board's columns) name
 * theirs with `data-flip-box` around them, and one that changes boxes flies
 * across. A row under the pointer, moved by the drag itself, says so with
 * `data-flip-held`.
 */
export function FlipList({
  listRef,
  order,
  when,
  most = Infinity,
  children,
}: {
  listRef: RefObject<HTMLElement | null>;
  order: string;
  /** Asked as the rows change: false leaves this change without motion. */
  when?: () => boolean;
  /** With more rows than this coming, going or changing places at once (another
   *  filter, another project), none glide; new ones still fade in. */
  most?: number;
  children: ReactNode;
}) {
  const play = (before: Places) => {
    const list = listRef.current;
    if (!list || before.size === 0 || (when && !when())) return;
    for (const copy of list.querySelectorAll(':scope > [data-flying]')) copy.remove();
    const rows = rowsIn(list);
    if (rows.length > FLIP_MAX_ROWS) return;
    for (const { row } of rows) stopFlip(row);
    const names = rows.map(({ name }) => name);
    const glides = most === Infinity || changedPlaces([...before.keys()], names) <= most;
    const view = clippingBoxOf(list);
    const near = (top: number) => top > view.top - view.height && top < view.bottom;
    const inView = (top: number) => top >= view.top && top < view.bottom;

    const moves: (() => void)[] = [];
    for (const { row, name } of rows) {
      const rect = row.getBoundingClientRect();
      const now = placeOf(row, rect);
      const was = before.get(name);
      if (now.held || was?.held || rect.width === 0) continue;
      if (!near(now.top) && !(was && near(was.top))) continue;
      const fadeIn = () => row.animate([{ opacity: 0 }, {}], { id: FLIP, ...motionTiming('slide') });
      if (!was) {
        moves.push(fadeIn);
      } else if (!glides) {
        continue;
      } else if (was.box !== now.box) {
        const seen = inView(was.top) && inView(now.top);
        moves.push(seen ? () => carry(list, row, was, rect) : fadeIn);
      } else if (Math.abs(was.left - now.left) + Math.abs(was.top - now.top) >= 1) {
        // Added to the row's own transform: a list being sorted by dragging
        // moves its rows with one too.
        const from: Keyframe = {
          transform: `translate(${was.left - now.left}px, ${was.top - now.top}px)`,
          composite: 'add',
        };
        moves.push(() => row.animate([from, { transform: 'none', composite: 'add' }], { id: FLIP, ...motionTiming('slide') }));
      }
    }
    for (const move of moves) move();
  };
  return (
    <BeforeChange of={order} read={() => readPlaces(listRef.current)} play={play}>
      {children}
    </BeforeChange>
  );
}
