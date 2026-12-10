'use client';

import { createContext, useCallback, useContext, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type ClientRect,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
  type MeasuringConfiguration,
} from '@dnd-kit/core';
import { applyDrop, bodyZone, type DropTarget, type DropZone, type Point } from '@/lib/workspace/drop';
import { findTabById, type Edge, type Tab } from '@/lib/workspace/layout';
import { cn } from '@/lib/utils';
import { tabKind } from './tab-kinds';
import { useWorkspace } from './workspace-context';

/**
 * Dragging tabs between groups. A tab dropped on a strip moves into that
 * group, at the place between tabs it was dropped; on a group's body it moves
 * into the group (the middle) or splits it (near an edge), so groups nest as
 * deep as the user drags them.
 *
 * While a tab is dragged it leaves its strip (a ghost follows the pointer),
 * and the strip under the pointer opens a gap where it would land: the tabs
 * after that place slide right to make room, as they would in a browser.
 */

const TAB_ID = 'tab:';
const STRIP_ID = 'strip:';
const BODY_ID = 'body:';

interface TabDndState {
  draggingTabId: string | null;
  target: DropTarget | null;
  /** How wide a gap the dragged tab needs in a strip. */
  gapWidth: number;
  /** Gaps slide open and shut; not on the first frame, when the dragged tab
   *  leaves its place and the gap opens there at once. */
  animate: boolean;
}

const TabDndContext = createContext<TabDndState>({ draggingTabId: null, target: null, gapWidth: 0, animate: false });

/** The space between two tabs in a strip (`gap-0.5`). */
const TAB_GAP_PX = 2;

function idAfter(prefix: string, id: string | number | undefined): string | null {
  return typeof id === 'string' && id.startsWith(prefix) ? id.slice(prefix.length) : null;
}

/** Where the pointer is, from where the drag started and how far it went. */
function pointerOf(event: DragMoveEvent | DragEndEvent): Point | null {
  const start = event.activatorEvent;
  if (!(start instanceof MouseEvent)) return null; // PointerEvent is a MouseEvent
  return { x: start.clientX + event.delta.x, y: start.clientY + event.delta.y };
}

/** Where among a strip's tabs (not counting the one dragged) the pointer is,
 *  by where the tabs show, the gap included: the gap stays put while the
 *  pointer is in it, and moves past a tab once the pointer is past that tab's
 *  middle. A tab sliding over never crosses the pointer, so it can't flicker. */
function stripIndex(groupId: string, draggedTabId: string, p: Point): number {
  const tabs = document.querySelectorAll<HTMLElement>(`[data-strip-group="${CSS.escape(groupId)}"] [data-tab-id]`);
  let index = 0;
  for (const el of tabs) {
    if (el.dataset.tabId === draggedTabId) continue;
    const r = el.getBoundingClientRect();
    if (p.x > r.left + r.width / 2) index += 1;
  }
  return index;
}

function targetOf(event: DragMoveEvent | DragEndEvent, draggedTabId: string): DropTarget | null {
  const over = event.over;
  const p = pointerOf(event);
  if (!over || !p) return null;
  const stripGroup = idAfter(STRIP_ID, over.id);
  if (stripGroup) return { groupId: stripGroup, zone: { kind: 'strip', index: stripIndex(stripGroup, draggedTabId, p) } };
  const bodyGroup = idAfter(BODY_ID, over.id);
  if (bodyGroup) return { groupId: bodyGroup, zone: bodyZone(over.rect, p) };
  return null;
}

export function TabDndProvider({ children }: { children: ReactNode }) {
  const { update, layout } = useWorkspace();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  const [target, setTarget] = useState<DropTarget | null>(null);
  const [gapWidth, setGapWidth] = useState(0);
  const [animate, setAnimate] = useState(false);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  // The dragged tab leaves its strip (it is hidden), so measuring it again
  // would put the ghost at the window's corner: it keeps the box it had when
  // the drag started.
  const startRectRef = useRef<{ el: HTMLElement; rect: ClientRect } | null>(null);
  const measuring = useMemo<MeasuringConfiguration>(
    () => ({
      draggable: {
        measure: (el: HTMLElement) => {
          const start = startRectRef.current;
          return start && start.el === el ? start.rect : el.getBoundingClientRect();
        },
      },
    }),
    [],
  );
  const targetRef = useRef<DropTarget | null>(null);

  const setDropTarget = useCallback((next: DropTarget | null) => {
    const prev = targetRef.current;
    const same =
      prev !== null &&
      next !== null &&
      prev.groupId === next.groupId &&
      JSON.stringify(prev.zone) === JSON.stringify(next.zone);
    if (same || (prev === null && next === null)) return;
    targetRef.current = next;
    setTarget(next);
  }, []);

  const onDragStart = useCallback(
    (event: DragStartEvent) => {
      const tabId = idAfter(TAB_ID, event.active.id);
      setDraggingTabId(tabId);
      if (!tabId) return;
      const el = document.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(tabId)}"]`);
      const rect = el?.getBoundingClientRect() ?? null;
      startRectRef.current = el && rect ? { el, rect } : null;
      setGapWidth((rect?.width ?? 0) + TAB_GAP_PX);
      // The gap starts where the tab was, so lifting it out moves nothing.
      const hit = findTabById(layoutRef.current.root, tabId);
      if (hit) {
        const index = hit.group.tabs.findIndex((t) => t.id === tabId);
        setDropTarget({ groupId: hit.group.id, zone: { kind: 'strip', index } });
      }
      setAnimate(false);
      requestAnimationFrame(() => requestAnimationFrame(() => setAnimate(true)));
    },
    [setDropTarget],
  );
  const onDragMove = useCallback(
    (event: DragMoveEvent) => {
      const tabId = idAfter(TAB_ID, event.active.id);
      setDropTarget(tabId ? targetOf(event, tabId) : null);
    },
    [setDropTarget],
  );
  const reset = useCallback(() => {
    startRectRef.current = null;
    setDraggingTabId(null);
    setDropTarget(null);
    setAnimate(false);
  }, [setDropTarget]);
  const onDragEnd = useCallback(
    (event: DragEndEvent) => {
      const tabId = idAfter(TAB_ID, event.active.id);
      const drop = tabId ? targetOf(event, tabId) : null;
      reset();
      if (tabId && drop) update((l) => applyDrop(l, tabId, drop));
    },
    [reset, update],
  );

  const dragging = draggingTabId ? findTabById(layout.root, draggingTabId)?.tab ?? null : null;
  const state = useMemo(() => ({ draggingTabId, target, gapWidth, animate }), [draggingTabId, target, gapWidth, animate]);
  return (
    <TabDndContext.Provider value={state}>
      <DndContext
        sensors={sensors}
        measuring={measuring}
        collisionDetection={pointerWithin}
        onDragStart={onDragStart}
        onDragMove={onDragMove}
        onDragEnd={onDragEnd}
        onDragCancel={reset}
      >
        {children}
        <DragOverlay dropAnimation={null}>{dragging ? <TabGhost tab={dragging} /> : null}</DragOverlay>
      </DndContext>
    </TabDndContext.Provider>
  );
}

function TabGhost({ tab }: { tab: Tab }) {
  const Label = tabKind(tab.ref).Label;
  return (
    <div className="flex h-8 max-w-[15rem] cursor-grabbing items-center gap-1.5 rounded-md border border-border bg-popover px-2.5 font-mono text-xs text-foreground shadow-lg [&>img]:shrink-0 [&>svg]:shrink-0">
      <Label tab={tab} />
    </div>
  );
}

export function useTabDrag(tabId: string) {
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: `${TAB_ID}${tabId}` });
  return { setNodeRef, listeners, isDragging };
}

export function useStripDrop(groupId: string) {
  return useDroppable({ id: `${STRIP_ID}${groupId}` }).setNodeRef;
}

export function useBodyDrop(groupId: string) {
  return useDroppable({ id: `${BODY_ID}${groupId}` }).setNodeRef;
}

/** The drop the pointer is over, if it is this group's. */
export function useDropTarget(groupId: string): DropZone | null {
  const { target } = useContext(TabDndContext);
  return target?.groupId === groupId ? target.zone : null;
}

export function useIsDraggingTab(): boolean {
  return useContext(TabDndContext).draggingTabId !== null;
}

/** A strip's gap for the dragged tab: the place among its tabs (not counting
 *  the dragged one) it opens before, and how each tab and the strip's end
 *  are styled to show it. Null while nothing is dragged. */
export function useStripGap(groupId: string): {
  draggingTabId: string;
  /** The index among the strip's other tabs the gap opens before; null when
   *  the pointer is not over this strip. */
  index: number | null;
  /** For the tab at `position` among the others. */
  before: (position: number) => CSSProperties;
  /** For the spacer after the last tab. */
  end: (count: number) => CSSProperties;
} | null {
  const { draggingTabId, target, gapWidth, animate } = useContext(TabDndContext);
  if (!draggingTabId) return null;
  const index = target?.groupId === groupId && target.zone.kind === 'strip' ? target.zone.index : null;
  const transition = animate ? 'margin-left 150ms ease, width 150ms ease' : undefined;
  return {
    draggingTabId,
    index,
    before: (position) => ({ marginLeft: index === position ? gapWidth : 0, transition }),
    end: (count) => ({ width: index !== null && index >= count ? gapWidth : 0, transition }),
  };
}

const EDGE_BOX: Record<Edge, string> = {
  left: 'inset-y-0 left-0 w-1/2',
  right: 'inset-y-0 right-0 w-1/2',
  top: 'inset-x-0 top-0 h-1/2',
  bottom: 'inset-x-0 bottom-0 h-1/2',
};

/** Where a dropped tab would land, over a group's body. Above the keep-alive
 *  terminal layer (z-45), which would otherwise hide it. */
export function BodyDropIndicator({ zone }: { zone: DropZone | null }) {
  if (!zone || zone.kind === 'strip') return null;
  return (
    <div
      className={cn(
        'pointer-events-none absolute z-[47] rounded-sm border-2 border-primary/50 bg-primary/10',
        zone.kind === 'center' ? 'inset-1' : EDGE_BOX[zone.edge],
      )}
    />
  );
}
