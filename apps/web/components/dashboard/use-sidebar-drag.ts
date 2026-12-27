import { useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

/** Same as the `w-14` both sidebars give their rail. */
export const RAIL_WIDTH = 56;

/** Apart, so a hand resting near the line doesn't flip the sidebar to and fro. */
const TO_RAIL_BELOW = 120;
const OUT_OF_RAIL_FROM = 160;

interface SidebarBounds {
  min: number;
  max: number;
}

export function draggedSidebar(
  edge: number,
  inRail: boolean,
  { min, max }: SidebarBounds,
): { inRail: boolean; width: number } {
  return {
    inRail: edge < (inRail ? OUT_OF_RAIL_FROM : TO_RAIL_BELOW),
    width: Math.min(max, Math.max(min, edge)),
  };
}

/**
 * Writes the width straight to `property` on the element and calls
 * `onWidthChange` only at the end, so the session list doesn't render on every
 * move. A drag that ends in the rail keeps the old width.
 */
export function useSidebarDrag({
  sidebarRef,
  property,
  width,
  inRail,
  bounds,
  onRailChange,
  onWidthChange,
}: {
  sidebarRef: RefObject<HTMLElement | null>;
  property: `--${string}`;
  width: number;
  inRail: boolean;
  bounds: SidebarBounds;
  onRailChange: (inRail: boolean) => void;
  onWidthChange: (width: number) => void;
}): { startDrag: (event: ReactPointerEvent<HTMLElement>) => void; draggingRef: RefObject<boolean> } {
  const draggingRef = useRef(false);

  const startDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    draggingRef.current = true;
    const grip = event.clientX - (inRail ? RAIL_WIDTH : width);
    let rail = inRail;
    let latest = width;
    const show = (next: number) => sidebarRef.current?.style.setProperty(property, `${next}px`);

    const move = (e: PointerEvent) => {
      const next = draggedSidebar(e.clientX - grip, rail, bounds);
      if (!next.inRail) {
        latest = next.width;
        show(latest);
      }
      if (next.inRail !== rail) {
        rail = next.inRail;
        onRailChange(rail);
      }
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      draggingRef.current = false;
      if (rail) show(width);
      else if (latest !== width) onWidthChange(latest);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  return { startDrag, draggingRef };
}
