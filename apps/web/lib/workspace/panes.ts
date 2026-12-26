import { allGroups, sideVisible, visibleRoot, type LayoutNode, type WorkspaceLayout } from './layout';

/** What a workspace draws, and what is still on its way off screen. */
export interface Panes {
  /** Changes when the reader shows, hides or maximizes something. */
  view: string;
  shown: ReadonlySet<string>;
  /** Groups put away a moment ago, drawn until they have slid out. */
  leaving: ReadonlySet<string>;
  /** Counts the slides, so each one plays once. */
  slide: number;
}

const groupIds = (node: LayoutNode): string[] => allGroups(node).map((group) => group.id);

function paneView(layout: WorkspaceLayout): string {
  return `${sideVisible(layout)}:${layout.maximizedGroupId ?? ''}`;
}

export function firstPanes(layout: WorkspaceLayout): Panes {
  return { view: paneView(layout), shown: new Set(groupIds(visibleRoot(layout))), leaving: new Set(), slide: 0 };
}

/**
 * The panes after a layout change; `prev` itself when nothing about them
 * changed. Showing, hiding or maximizing slides. A tab dragged into a split
 * does not (it is already where it was dropped), nor does another workspace.
 */
export function nextPanes(prev: Panes, layout: WorkspaceLayout): Panes {
  const next = firstPanes(layout);
  const sameShown = next.shown.size === prev.shown.size && [...next.shown].every((id) => prev.shown.has(id));
  if (sameShown && next.view === prev.view) return prev;
  const slides = !sameShown && next.view !== prev.view && [...prev.shown].some((id) => next.shown.has(id));
  const inTree = new Set(groupIds(layout.root));
  const leaving = [...prev.leaving, ...(slides ? prev.shown : [])].filter((id) => !next.shown.has(id) && inTree.has(id));
  return { ...next, leaving: new Set(leaving), slide: slides ? prev.slide + 1 : prev.slide };
}

export type PaneState = 'shown' | 'leaving' | 'away';

/** A node is as present as the most present group in it. */
export function paneState(panes: Panes, node: LayoutNode): PaneState {
  const ids = groupIds(node);
  if (ids.some((id) => panes.shown.has(id))) return 'shown';
  return ids.some((id) => panes.leaving.has(id)) ? 'leaving' : 'away';
}
