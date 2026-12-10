/**
 * Where a dragged tab lands, as pure functions of the layout and the pointer
 * (the drag itself is components/workspace/tab-dnd.tsx).
 */

import { findTabById, moveTab, splitWithTab, type Edge, type WorkspaceLayout } from './layout';

/** A strip (at a place between its tabs), a body's middle, or near one of a
 *  body's edges. */
export type DropZone = { kind: 'strip'; index: number } | { kind: 'center' } | { kind: 'edge'; edge: Edge };

export interface DropTarget {
  groupId: string;
  zone: DropZone;
}

/** How far in from a body's edge a drop splits instead of moving in. */
const EDGE_BAND = 0.25;

export interface Point {
  x: number;
  y: number;
}

/** Which part of a group's body the pointer is over. */
export function bodyZone(rect: { left: number; top: number; width: number; height: number }, p: Point): DropZone {
  const fx = rect.width > 0 ? (p.x - rect.left) / rect.width : 0.5;
  const fy = rect.height > 0 ? (p.y - rect.top) / rect.height : 0.5;
  const edges: Array<{ edge: Edge; distance: number }> = [
    { edge: 'left', distance: fx },
    { edge: 'right', distance: 1 - fx },
    { edge: 'top', distance: fy },
    { edge: 'bottom', distance: 1 - fy },
  ];
  const nearest = edges.reduce((a, b) => (b.distance < a.distance ? b : a));
  return nearest.distance < EDGE_BAND ? { kind: 'edge', edge: nearest.edge } : { kind: 'center' };
}

/** The layout after dropping `tabId` on `target`; unchanged when the drop
 *  would do nothing (onto its own group's middle, say). */
export function applyDrop(layout: WorkspaceLayout, tabId: string, target: DropTarget): WorkspaceLayout {
  const hit = findTabById(layout.root, tabId);
  if (!hit) return layout;
  const same = hit.group.id === target.groupId;
  switch (target.zone.kind) {
    case 'strip':
      return moveTab(layout, tabId, target.groupId, target.zone.index);
    case 'center':
      return same ? layout : moveTab(layout, tabId, target.groupId);
    case 'edge':
      return splitWithTab(layout, tabId, target.groupId, target.zone.edge);
  }
}
