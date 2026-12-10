/**
 * The new-session page's side panel: a workspace's side panel with no chat
 * beside it (the page's composer takes the chat's place, outside the layout).
 * Its layout holds only side groups; with nothing open it is one empty side
 * group listing what can be opened. `sideHidden` is whether it is put away.
 * Each folder the page is pointed at keeps its own panel layout, apart from
 * the layout of that folder's workspace.
 */

import {
  LAYOUT_VERSION,
  allGroups,
  emptyGroup,
  fixLayout,
  isChatRef,
  isSideGroup,
  sideGroups,
  type LayoutNode,
  type WorkspaceLayout,
} from './layout';

/** Where the page's panel for a workspace is saved (see `loadLayout`). */
export function panelLayoutKey(workspaceKey: string): string {
  return `new-session:${workspaceKey}`;
}

/** Nothing open: one empty side group, shown or put away. */
export function emptyPanel(hidden: boolean): WorkspaceLayout {
  const group = emptyGroup({ side: true });
  return { version: LAYOUT_VERSION, root: group, focusedGroupId: group.id, sideHidden: hidden };
}

function withoutChats(node: LayoutNode): LayoutNode {
  if (node.type === 'split') return { ...node, children: node.children.map(withoutChats) };
  const tabs = node.tabs.filter((t) => !isChatRef(t.ref));
  return tabs.length === node.tabs.length ? node : { ...node, tabs };
}

/**
 * A panel layout after any change: no chat ever opens in it, and closing its
 * last tab puts it away, as closing the last tab of a workspace's side panel
 * does. The width it last took is kept.
 */
export function fixPanel(layout: WorkspaceLayout): WorkspaceLayout {
  const next = fixLayout({ ...layout, root: withoutChats(layout.root) });
  if (sideGroups(next.root).length > 0 && allGroups(next.root).every(isSideGroup)) return next;
  const empty = emptyPanel(true);
  return next.sideSize === undefined ? empty : { ...empty, sideSize: next.sideSize };
}
