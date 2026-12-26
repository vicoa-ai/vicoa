import type { DropAnimationFunction } from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';
import { motionTiming } from '@/lib/layout-motion';

/** The `opacity-30` a card's slot has while the card is being dragged. */
const SLOT_OPACITY = 0.3;

/**
 * For a `<DragOverlay>`: what was let go glides into the slot it was dropped
 * on, or back to where it came from. The part of the overlay marked
 * `data-lifted` puts its tilt and shadow down on the way, and the slot stays as
 * faint as it was during the drag until the overlay has landed on it.
 */
export const settleDrop: DropAnimationFunction = ({ active, dragOverlay, transform }) => {
  const timing = motionTiming('slide');
  const landed = {
    ...transform,
    x: transform.x + active.rect.left - dragOverlay.rect.left,
    y: transform.y + active.rect.top - dragOverlay.rect.top,
  };
  const lifted = dragOverlay.node.querySelector<HTMLElement>('[data-lifted]');
  active.node.animate({ opacity: [SLOT_OPACITY, SLOT_OPACITY] }, timing);
  lifted?.animate({ opacity: 1, rotate: '0deg', boxShadow: '0 0 0 0 transparent' }, { ...timing, fill: 'forwards' });
  const flight = dragOverlay.node.animate(
    [{ transform: CSS.Transform.toString(transform) ?? 'none' }, { transform: CSS.Transform.toString(landed) ?? 'none' }],
    { ...timing, fill: 'forwards' },
  );
  return flight.finished.then(
    () => {},
    () => {},
  );
};
