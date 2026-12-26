import { motionTiming, playLayoutMotion } from '@/lib/layout-motion';

/**
 * The slide of a workspace's groups, over the boxes `SplitView` draws: a
 * `data-pane` (`shown` or `leaving`) for each child of a split, and in it one
 * box that fills it. A group that comes or goes keeps its full size and moves,
 * clipped by its pane, while the panes beside it take or give the room.
 */

const SLIDE = 'pane';
const ENTERING = 'data-entering';
const PINNED = ['position', 'width', 'height', 'top', 'right', 'bottom', 'left'];

export type PaneSizes = ReadonlyMap<Element, { width: number; height: number }>;

const panesIn = (root: HTMLElement): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('[data-pane]')];

const contentOf = (pane: HTMLElement): HTMLElement | null =>
  pane.firstElementChild instanceof HTMLElement ? pane.firstElementChild : null;

const inRow = (pane: HTMLElement): boolean => pane.dataset.axis === 'row';

const lengthOf = (pane: HTMLElement, size: { width: number; height: number }): number =>
  inRow(pane) ? size.width : size.height;

export function readPanes(root: HTMLElement | null): PaneSizes {
  return new Map((root ? panesIn(root) : []).map((pane) => [pane, pane.getBoundingClientRect()]));
}

function pin(pane: HTMLElement, length: number, end: boolean): void {
  const content = contentOf(pane);
  if (!content) return;
  const row = inRow(pane);
  Object.assign(content.style, {
    position: 'absolute',
    width: row ? `${length}px` : '100%',
    height: row ? '100%' : `${length}px`,
    ...(row ? { top: '0px', [end ? 'right' : 'left']: '0px' } : { left: '0px', [end ? 'bottom' : 'top']: '0px' }),
  });
  pane.style.overflow = 'hidden';
}

function unpin(pane: HTMLElement): void {
  pane.removeAttribute(ENTERING);
  const content = contentOf(pane);
  for (const property of PINNED) content?.style.removeProperty(property);
  pane.style.removeProperty('overflow');
}

/** How long the content of a pane caught mid-slide is; null at rest. */
function pinnedLength(pane: HTMLElement): number | null {
  const content = contentOf(pane);
  if (content?.style.position !== 'absolute') return null;
  return Number.parseFloat(inRow(pane) ? content.style.width : content.style.height);
}

const atLength = (length: number): Keyframe => ({ flex: `0 0 ${length}px`, minWidth: '0px', minHeight: '0px' });
const REST_OF_ROOM: Keyframe = { flex: '1 1 0px' };

/** Slides the panes from the sizes they had to the ones they have now. */
export function slidePanes(root: HTMLElement, before: PaneSizes): Promise<void> {
  const splits = new Map<Element, HTMLElement[]>();
  const pinnedBefore = new Map<HTMLElement, number>();
  for (const pane of panesIn(root)) {
    for (const animation of pane.getAnimations()) if (animation.id === SLIDE) animation.cancel();
    const pinned = pinnedLength(pane);
    if (pinned !== null) pinnedBefore.set(pane, pinned);
    unpin(pane);
    const parent = pane.parentElement;
    if (parent) splits.set(parent, [...(splits.get(parent) ?? []), pane]);
  }

  const sizeBefore = (pane: HTMLElement): number => {
    const size = before.get(pane);
    return size ? lengthOf(pane, size) : 0;
  };
  const leaving = (pane: HTMLElement): boolean => pane.dataset.pane === 'leaving';
  const entering = (pane: HTMLElement): boolean => !leaving(pane) && (!before.has(pane) || pinnedBefore.has(pane));

  const moves: { pane: HTMLElement; from: number; fills: boolean }[] = [];
  const clipped: HTMLElement[] = [];
  let opens = false;
  for (const panes of splits.values()) {
    const firstStaying = panes.findIndex((pane) => !leaving(pane) && !entering(pane));
    // The whole split comes or goes: the pane it is in slides, not its parts.
    if (firstStaying < 0) continue;
    const moving = panes.some((pane) => leaving(pane) || entering(pane));
    panes.forEach((pane, i) => {
      moves.push({ pane, from: sizeBefore(pane), fills: moving && i === firstStaying });
      if (!leaving(pane) && !entering(pane)) return;
      clipped.push(pane);
      if (leaving(pane)) pin(pane, pinnedBefore.get(pane) ?? sizeBefore(pane), i < firstStaying);
      else opens = true;
    });
  }
  const targets = moves.map((move) => ({ ...move, to: lengthOf(move.pane, move.pane.getBoundingClientRect()) }));
  for (const { pane, to } of targets) {
    if (!entering(pane)) continue;
    const siblings = splits.get(pane.parentElement ?? pane) ?? [];
    const stays = siblings.findIndex((sibling) => !leaving(sibling) && !entering(sibling));
    pin(pane, to, siblings.indexOf(pane) < stays);
    pane.setAttribute(ENTERING, '');
  }

  // Each holds its end until all are there: a pane that let go a frame early
  // would share out the room by itself.
  const timing: KeyframeAnimationOptions = {
    id: SLIDE,
    fill: 'forwards',
    ...motionTiming(opens ? 'panel-in' : 'panel-out'),
  };
  const slides: Animation[] = [];
  return playLayoutMotion(() => {
    for (const { pane, from, to, fills } of targets) {
      if (!fills && Math.abs(from - to) <= 0.5) continue;
      slides.push(pane.animate(fills ? [REST_OF_ROOM, REST_OF_ROOM] : [atLength(from), atLength(to)], timing));
    }
    return slides;
  }).then(() => {
    for (const slide of slides) slide.cancel();
    for (const pane of clipped) if (!pane.getAnimations().some((animation) => animation.id === SLIDE)) unpin(pane);
  });
}
