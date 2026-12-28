'use client';

import { useEffect, useLayoutEffect, useRef, type ComponentProps, type MouseEvent, type PointerEvent } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

import { ACTIVE_TAB } from '@/components/ui/tab-indicator';
import { cn } from '@/lib/utils';

/** The arrow and, next to it, the fade. */
const EDGE_PX = 36;
const DRAG_STARTS_AT_PX = 4;
const WHEEL_LINE_PX = 16;

interface Span {
  start: number;
  width: number;
}

/** How much of each end the arrow and fade take. */
export function edgesOf(visible: Span, contentWidth: number): { start: number; end: number } {
  const hiddenAfter = contentWidth - visible.start - visible.width;
  const edge = (hidden: number) => Math.max(0, Math.min(hidden, EDGE_PX));
  return { start: edge(visible.start), end: edge(hiddenAfter) };
}

/** Where to scroll so that `item` stands clear of the arrows; null when it does. */
export function scrollToShow(item: Span, visible: Span): number | null {
  const before = item.start - EDGE_PX;
  const after = item.start + item.width + EDGE_PX - visible.width;
  if (before < visible.start) return Math.max(0, before);
  return after > visible.start ? after : null;
}

function visibleSpan(row: HTMLElement): Span {
  return { start: row.scrollLeft, width: row.clientWidth };
}

function drawEdges(row: HTMLElement): void {
  const { start, end } = edgesOf(visibleSpan(row), row.scrollWidth);
  row.style.setProperty('--edge-start', `${start}px`);
  row.style.setProperty('--edge-end', `${end}px`);
  // Less than a pixel is what a zoomed page leaves over at the very end.
  row.parentElement?.toggleAttribute('data-more-start', start >= 1);
  row.parentElement?.toggleAttribute('data-more-end', end >= 1);
}

function glide(row: HTMLElement, left: number): void {
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  row.scrollTo({ left, behavior: still ? 'instant' : 'smooth' });
}

const ARROW =
  'absolute inset-y-0 z-10 grid w-5 cursor-pointer place-items-center text-muted-foreground transition-[opacity,color] hover:text-foreground pointer-events-none opacity-0';

/**
 * A row of tabs that may not all fit: an end with more fades and gets an arrow. The
 * tab selected by its ARIA state is scrolled into view when `value` changes.
 * `className` is for the box around the row, which must be given its width.
 */
export function ScrollRow({ value, className, ...props }: ComponentProps<'div'> & { value: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ fromX: number; fromScroll: number; moved: boolean } | null>(null);
  const shown = useRef(false);

  useLayoutEffect(() => {
    const row = ref.current;
    const tab = row?.querySelector<HTMLElement>(ACTIVE_TAB);
    if (!row) return;
    const left = tab ? scrollToShow({ start: tab.offsetLeft, width: tab.offsetWidth }, visibleSpan(row)) : null;
    if (left !== null) {
      if (shown.current) glide(row, left);
      else row.scrollLeft = left;
    }
    shown.current = true;
  }, [value]);

  useLayoutEffect(() => {
    if (ref.current) drawEdges(ref.current);
  });

  useEffect(() => {
    const row = ref.current;
    if (!row) return;
    // Not `onWheel`: React's listener is passive, so the page would scroll too.
    const onWheel = (event: WheelEvent) => {
      if (row.scrollWidth <= row.clientWidth || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      event.preventDefault();
      row.scrollLeft += event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? WHEEL_LINE_PX : 1);
    };
    const observer = new ResizeObserver(() => drawEdges(row));
    observer.observe(row);
    row.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      observer.disconnect();
      row.removeEventListener('wheel', onWheel);
    };
  }, []);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    // A finger already scrolls the row.
    const drags = event.pointerType === 'mouse' && event.button === 0;
    drag.current = drags ? { fromX: event.clientX, fromScroll: event.currentTarget.scrollLeft, moved: false } : null;
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const from = drag.current;
    if (!from || event.buttons === 0) return;
    const by = event.clientX - from.fromX;
    if (!from.moved) {
      if (Math.abs(by) < DRAG_STARTS_AT_PX) return;
      from.moved = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    event.currentTarget.scrollLeft = from.fromScroll - by;
  };
  const onClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    if (!drag.current?.moved) return;
    drag.current = null;
    event.preventDefault();
    event.stopPropagation();
  };

  /** Nearly a full row on, so that the last tab seen is still there to go by. */
  const turn = (direction: 1 | -1) => {
    const row = ref.current;
    if (row) glide(row, row.scrollLeft + direction * (row.clientWidth - 2 * EDGE_PX));
  };
  const arrow = (direction: 1 | -1) => (
    // For the mouse only: the keyboard moves from tab to tab, and keeps its focus.
    <button
      type="button"
      aria-hidden
      tabIndex={-1}
      title="More"
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => turn(direction)}
      className={cn(
        ARROW,
        direction < 0
          ? 'left-0 group-data-[more-start]/scroll-row:pointer-events-auto group-data-[more-start]/scroll-row:opacity-100'
          : 'right-0 group-data-[more-end]/scroll-row:pointer-events-auto group-data-[more-end]/scroll-row:opacity-100',
      )}
    >
      {direction < 0 ? <ChevronLeft className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
    </button>
  );

  return (
    <div className={cn('group/scroll-row relative min-w-0', className)}>
      <div
        {...props}
        ref={ref}
        onScroll={(event) => drawEdges(event.currentTarget)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onClickCapture={onClickCapture}
        onDragStart={(event) => event.preventDefault()}
        className={cn(
          'relative flex select-none gap-1 scroll-px-9 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
          '[mask-image:linear-gradient(to_right,transparent_calc(var(--edge-start,0px)*0.55),black_var(--edge-start,0px),black_calc(100%-var(--edge-end,0px)),transparent_calc(100%-var(--edge-end,0px)*0.55))]',
        )}
      />
      {arrow(-1)}
      {arrow(1)}
    </div>
  );
}
