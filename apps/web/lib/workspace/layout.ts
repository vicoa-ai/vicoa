/**
 * The session workspace's layout: tabs in groups, groups in splits that nest
 * without limit. Pure data and pure functions, so the shell, persistence and
 * tests all share one model and nothing here touches React or the DOM.
 *
 * A workspace is one worktree (or a project folder without worktrees) on one
 * machine. Everything opened for it lives in one tree: chats (and new chats
 * still being written), the Changes and Files views, open files and diffs,
 * terminals, the task board, tasks, automations, and other sessions opened
 * from a link to look at beside the chat.
 *
 * The "side panel" is not a separate structure: it is every group that holds
 * no chat tab. Hiding it keeps those groups (and their tabs) in the tree and
 * only leaves them out of what is drawn (see {@link visibleRoot}).
 */

import type { ImportItem } from '@/lib/session-import';

export const LAYOUT_VERSION = 1;

/** What a tab shows. One per kind of thing a workspace can open. */
export type TabRef =
  | { kind: 'chat'; instanceId: string }
  /** A new chat being written: the new-session composer, until its session
   *  starts and the tab becomes that session's chat. With `side` it is part
   *  of the side panel instead, and becomes a `session` tab. */
  | { kind: 'new-chat'; draftId: string; taskId?: string; subtaskIds?: string[]; side?: true; agent?: string }
  | { kind: 'changes' }
  | { kind: 'files' }
  /** The project's tasks, as a board or a list. */
  | { kind: 'tasks' }
  | {
      kind: 'file';
      path: string;
      mode: FileTabMode;
      baseRef?: FileBaseRef;
      /** The folder of the repository inside the workspace that holds the
       *  file; absent for the workspace's own. */
      repo?: string;
    }
  | { kind: 'terminal'; terminalId: string }
  /** Its address is kept with the page (lib/browser/pages.ts), as it changes with
   *  every link followed. */
  | { kind: 'browser'; browserId: string }
  | { kind: 'task'; taskId: string }
  | { kind: 'automation'; automationId: string }
  /** A session in the side panel, not one of the workspace's chats: its
   *  group stays part of the side panel and the URL keeps naming the chat it
   *  was opened from. */
  | { kind: 'session'; instanceId: string }
  | { kind: 'history' }
  /** One of the user's agents: who it is and how it is set up. */
  | { kind: 'agent'; agentProfileId: string; view?: AgentTabView }
  | LocalSessionRef;

/** One of an agent's documents, opened from the overview its tab begins on. */
export type AgentTabView = 'instructions' | 'memory';

/** A session not imported yet; the tab becomes a `session` tab once it is. */
export interface LocalSessionRef extends ImportItem {
  kind: 'local-session';
  title: string;
}

export type TabKind = TabRef['kind'];
export type FileTabMode = 'edit' | 'diff';
/** What a diff compares the file with: the last commit, what is staged, or the
 *  merge base with another branch. */
export type FileBaseRef = 'HEAD' | 'index' | BranchBase;

export interface BranchBase {
  commit: string;
  /** The branch as the Changes tab named it. */
  branch: string;
  /** The file's path in its repository back then, if it was renamed since. */
  path?: string;
}

export interface Tab {
  id: string;
  ref: TabRef;
  /** A preview tab (shown in italics) is replaced by the next single click in
   *  the Changes list or the Files tree. Editing it or opening it again for
   *  good keeps it. */
  preview?: boolean;
}

export interface Group {
  type: 'group';
  id: string;
  tabs: Tab[];
  activeTabId: string | null;
  /** Only meaningful while the group is empty: an empty group opened by the
   *  side panel toggle is part of the side panel and lists what can be opened.
   *  Any other empty group is dropped by {@link normalizeRoot}. Cleared once
   *  the group gets a tab. */
  side?: boolean;
  /** Also only while empty: where the workspace's chats were until the last
   *  one closed. It stays, offering a new chat, so a workspace always has
   *  somewhere to talk to an agent; the next chat opens in it. */
  main?: boolean;
}

export type SplitDirection = 'row' | 'column';

export interface Split {
  type: 'split';
  id: string;
  direction: SplitDirection;
  children: LayoutNode[];
  /** One fraction per child, summing to 1. */
  sizes: number[];
}

export type LayoutNode = Group | Split;

export interface WorkspaceLayout {
  version: typeof LAYOUT_VERSION;
  root: LayoutNode;
  focusedGroupId: string;
  /** The side panel is hidden: groups without a chat are kept but not drawn. */
  sideHidden: boolean;
  /** View state: this group fills the workspace. Not persisted. */
  maximizedGroupId?: string;
  /** The fraction of its row the side panel last took, reused the next time a
   *  link opens one. */
  sideSize?: number;
}

export type Edge = 'left' | 'right' | 'top' | 'bottom';

/** How wide a side group opens the first time, as a fraction of its row. */
export const DEFAULT_SIDE_SIZE = 0.42;

let idSeq = 0;

/** Unique within a run and across runs (time + counter + random), which is all a
 *  persisted layout needs. */
export function newId(prefix: 't' | 'g' | 's' | 'd' | 'b'): string {
  idSeq += 1;
  return `${prefix}-${Date.now().toString(36)}${idSeq.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Tabs that may exist only once per workspace share a key; opening a ref
 *  whose key is already open focuses that tab instead of adding another. */
export function tabKey(ref: TabRef): string {
  switch (ref.kind) {
    case 'chat':
      return `chat:${ref.instanceId}`;
    case 'new-chat':
      return `new-chat:${ref.draftId}`;
    case 'changes':
      return 'changes';
    case 'files':
      return 'files';
    case 'tasks':
      return 'tasks';
    case 'file':
      return `file:${ref.mode}:${ref.path}`;
    case 'terminal':
      return `terminal:${ref.terminalId}`;
    case 'browser':
      return `browser:${ref.browserId}`;
    case 'task':
      return `task:${ref.taskId}`;
    case 'automation':
      return `automation:${ref.automationId}`;
    case 'session':
      return `session:${ref.instanceId}`;
    case 'history':
      return 'history';
    case 'agent':
      return `agent:${ref.agentProfileId}`;
    case 'local-session':
      return `local-session:${ref.machineId}:${ref.agent}:${ref.nativeId}`;
  }
}

// ── Reading the tree ─────────────────────────────────────────────────────────

export function emptyGroup(opts: { side?: boolean; main?: boolean } = {}): Group {
  return {
    type: 'group',
    id: newId('g'),
    tabs: [],
    activeTabId: null,
    ...(opts.side ? { side: true } : {}),
    ...(opts.main ? { main: true } : {}),
  };
}

export function makeTab(ref: TabRef, opts: { preview?: boolean } = {}): Tab {
  return { id: newId('t'), ref, ...(opts.preview ? { preview: true } : {}) };
}

/** One group holding one chat: what a workspace looks like the first time. */
export function defaultLayout(chatInstanceId?: string): WorkspaceLayout {
  const group = emptyGroup();
  if (chatInstanceId) {
    const tab = makeTab({ kind: 'chat', instanceId: chatInstanceId });
    group.tabs = [tab];
    group.activeTabId = tab.id;
  }
  return { version: LAYOUT_VERSION, root: group, focusedGroupId: group.id, sideHidden: false };
}

/** Every group, in reading order (left to right, top to bottom). */
export function allGroups(node: LayoutNode): Group[] {
  if (node.type === 'group') return [node];
  return node.children.flatMap(allGroups);
}

export function findGroup(node: LayoutNode, groupId: string): Group | null {
  return allGroups(node).find((g) => g.id === groupId) ?? null;
}

export function findTab(
  node: LayoutNode,
  match: (tab: Tab) => boolean,
): { group: Group; tab: Tab } | null {
  for (const group of allGroups(node)) {
    const tab = group.tabs.find(match);
    if (tab) return { group, tab };
  }
  return null;
}

export function findTabByKey(node: LayoutNode, key: string): { group: Group; tab: Tab } | null {
  return findTab(node, (tab) => tabKey(tab.ref) === key);
}

export function findTabById(node: LayoutNode, tabId: string): { group: Group; tab: Tab } | null {
  return findTab(node, (tab) => tab.id === tabId);
}

export function activeTab(group: Group): Tab | null {
  return group.tabs.find((t) => t.id === group.activeTabId) ?? null;
}

/** Lives where chats live: a chat, or a new one not written in the side
 *  panel. */
export function isChatRef(ref: TabRef): boolean {
  return ref.kind === 'chat' || (ref.kind === 'new-chat' && !ref.side);
}

export function showsChat(ref: TabRef): ref is Extract<TabRef, { kind: 'chat' | 'session' }> {
  return ref.kind === 'chat' || ref.kind === 'session';
}

export function hasChat(group: Group): boolean {
  return group.tabs.some((t) => isChatRef(t.ref));
}

/** Part of the side panel: holds tabs but no chat, or is the empty group the
 *  side panel toggle opened. */
export function isSideGroup(group: Group): boolean {
  return group.tabs.length > 0 ? !hasChat(group) : group.side === true;
}

export function sideGroups(node: LayoutNode): Group[] {
  return allGroups(node).filter(isSideGroup);
}

/** The side panel is on screen: not hidden, and there is something in it. */
export function sideVisible(layout: WorkspaceLayout): boolean {
  return !layout.sideHidden && sideGroups(layout.root).length > 0;
}

export function chatInstanceIds(node: LayoutNode): string[] {
  const ids: string[] = [];
  for (const group of allGroups(node)) {
    for (const tab of group.tabs) if (tab.ref.kind === 'chat') ids.push(tab.ref.instanceId);
  }
  return ids;
}

export function shownSessionIds(node: LayoutNode): string[] {
  const ids = new Set<string>();
  for (const group of allGroups(node)) {
    for (const tab of group.tabs) if (showsChat(tab.ref)) ids.add(tab.ref.instanceId);
  }
  return [...ids];
}

/** The chat a workspace would show first: the focused group's, else the
 *  first chat in reading order. Null when no chat is open. */
export function focusedChatId(layout: WorkspaceLayout): string | null {
  const focused = findGroup(layout.root, layout.focusedGroupId);
  const tab = focused ? activeTab(focused) : null;
  if (tab?.ref.kind === 'chat') return tab.ref.instanceId;
  for (const group of allGroups(layout.root)) {
    const active = activeTab(group);
    if (active?.ref.kind === 'chat') return active.ref.instanceId;
  }
  return chatInstanceIds(layout.root)[0] ?? null;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where each group sits in a unit square, from the split sizes. Drives the
 *  "beside" placement: which side group is right of (or below) a chat. */
export function groupRects(node: LayoutNode, rect: Rect = { x: 0, y: 0, w: 1, h: 1 }): Map<string, Rect> {
  const out = new Map<string, Rect>();
  if (node.type === 'group') {
    out.set(node.id, rect);
    return out;
  }
  let offset = 0;
  node.children.forEach((child, i) => {
    const size = node.sizes[i] ?? 0;
    const childRect =
      node.direction === 'row'
        ? { x: rect.x + rect.w * offset, y: rect.y, w: rect.w * size, h: rect.h }
        : { x: rect.x, y: rect.y + rect.h * offset, w: rect.w, h: rect.h * size };
    offset += size;
    for (const [id, r] of groupRects(child, childRect)) out.set(id, r);
  });
  return out;
}

// ── Keeping the tree tidy ────────────────────────────────────────────────────

/** Fractions that sum to 1; anything unusable (a zero, a NaN, a negative)
 *  resets the row to equal shares. */
export function normalizeSizes(sizes: number[]): number[] {
  if (sizes.length === 0) return [];
  const usable = sizes.every((s) => Number.isFinite(s) && s > 0);
  if (!usable) return sizes.map(() => 1 / sizes.length);
  const total = sizes.reduce((a, b) => a + b, 0);
  return sizes.map((s) => s / total);
}

function normalizeNode(node: LayoutNode, keep: (group: Group) => boolean): LayoutNode | null {
  if (node.type === 'group') return keep(node) ? node : null;
  const kids: Array<{ node: LayoutNode; size: number }> = [];
  const parentSizes = normalizeSizes(
    node.children.map((_, i) => node.sizes[i] ?? 1 / Math.max(node.children.length, 1)),
  );
  node.children.forEach((child, i) => {
    const next = normalizeNode(child, keep);
    if (!next) return;
    const size = parentSizes[i] ?? 0;
    if (next.type === 'split' && next.direction === node.direction) {
      // A row inside a row is just a longer row.
      const inner = normalizeSizes(next.sizes);
      next.children.forEach((grandchild, j) => kids.push({ node: grandchild, size: size * (inner[j] ?? 0) }));
    } else {
      kids.push({ node: next, size });
    }
  });
  if (kids.length === 0) return null;
  if (kids.length === 1) return kids[0].node;
  return { ...node, children: kids.map((k) => k.node), sizes: normalizeSizes(kids.map((k) => k.size)) };
}

/** Drop empty groups (except a side or chat placeholder), lift a split's
 *  only child, flatten a split inside a split of the same direction, fix the
 *  sizes. An emptied-out tree becomes one empty group, never nothing. */
export function normalizeRoot(root: LayoutNode): LayoutNode {
  return (
    normalizeNode(root, (g) => g.tabs.length > 0 || g.side === true || g.main === true) ?? emptyGroup({ main: true })
  );
}

function fixGroup(group: Group): Group {
  let next = group;
  if (next.tabs.length > 0 && (next.side || next.main)) {
    const { side: _side, main: _main, ...rest } = next;
    next = rest;
  }
  const activeOk = next.tabs.some((t) => t.id === next.activeTabId);
  if (!activeOk) next = { ...next, activeTabId: next.tabs[0]?.id ?? null };
  return next;
}

function mapGroups(node: LayoutNode, fn: (group: Group) => Group): LayoutNode {
  if (node.type === 'group') return fn(node);
  return { ...node, children: node.children.map((c) => mapGroups(c, fn)) };
}

/** Bring a layout back to its invariants after any change. */
export function fixLayout(layout: WorkspaceLayout): WorkspaceLayout {
  const root = normalizeRoot(mapGroups(layout.root, fixGroup));
  const groups = allGroups(root);
  const focused =
    groups.find((g) => g.id === layout.focusedGroupId) ?? groups.find(hasChat) ?? groups[0];
  const next: WorkspaceLayout = { ...layout, root, focusedGroupId: focused.id };
  if (next.maximizedGroupId && !groups.some((g) => g.id === next.maximizedGroupId)) {
    delete next.maximizedGroupId;
  }
  return next;
}

function updateGroup(layout: WorkspaceLayout, groupId: string, fn: (group: Group) => Group): WorkspaceLayout {
  return { ...layout, root: mapGroups(layout.root, (g) => (g.id === groupId ? fn(g) : g)) };
}

/** Replace the node with `id` by `replacement` (or remove it, with null). */
function replaceNode(node: LayoutNode, id: string, replacement: LayoutNode | null): LayoutNode | null {
  if (node.id === id) return replacement;
  if (node.type === 'group') return node;
  const children: LayoutNode[] = [];
  const sizes: number[] = [];
  node.children.forEach((child, i) => {
    const next = replaceNode(child, id, replacement);
    if (next) {
      children.push(next);
      sizes.push(node.sizes[i] ?? 0);
    }
  });
  return { ...node, children, sizes };
}

function parentOf(node: LayoutNode, id: string): Split | null {
  if (node.type === 'group') return null;
  for (const child of node.children) {
    if (child.id === id) return node;
    const found = parentOf(child, id);
    if (found) return found;
  }
  return null;
}

// ── Changing the tree ────────────────────────────────────────────────────────

export function focusGroup(layout: WorkspaceLayout, groupId: string): WorkspaceLayout {
  if (layout.focusedGroupId === groupId || !findGroup(layout.root, groupId)) return layout;
  return { ...layout, focusedGroupId: groupId };
}

/** Show `tabId` in its group and focus that group. */
export function activateTab(layout: WorkspaceLayout, tabId: string): WorkspaceLayout {
  const hit = findTabById(layout.root, tabId);
  if (!hit) return layout;
  const next = updateGroup(layout, hit.group.id, (g) => ({ ...g, activeTabId: tabId }));
  return { ...next, focusedGroupId: hit.group.id, ...(isSideGroup(hit.group) ? { sideHidden: false } : {}) };
}

/** Keep a preview tab for good (it was edited, or opened again on purpose). */
export function pinTab(layout: WorkspaceLayout, tabId: string): WorkspaceLayout {
  const hit = findTabById(layout.root, tabId);
  if (!hit?.tab.preview) return layout;
  return updateGroup(layout, hit.group.id, (g) => ({
    ...g,
    tabs: g.tabs.map((t) => (t.id === tabId ? { id: t.id, ref: t.ref } : t)),
  }));
}

function findOpen(layout: WorkspaceLayout, ref: TabRef): { group: Group; tab: Tab } | null {
  return (
    findTabByKey(layout.root, tabKey(ref)) ??
    (ref.kind === 'session' ? findTabByKey(layout.root, tabKey({ kind: 'chat', instanceId: ref.instanceId })) : null)
  );
}

export interface OpenTabOptions {
  /** The group to open it in; the focused group by default. */
  groupId?: string;
  /** Open as the group's preview tab, replacing the one there. */
  preview?: boolean;
}

/** A choice to compare with what is staged was made in the tab itself, so only
 *  another branch ends it. */
function reopenedAs(open: TabRef, ref: TabRef): TabRef {
  if (ref.kind === 'agent') return ref;
  if (open.kind !== 'file' || ref.kind !== 'file' || ref.mode !== 'diff') return open;
  const againstBranch = typeof ref.baseRef === 'object' || typeof open.baseRef === 'object';
  return againstBranch ? ref : open;
}

function showTabAs(layout: WorkspaceLayout, open: Tab, ref: TabRef, preview: boolean | undefined): WorkspaceLayout {
  const reopened = reopenedAs(open.ref, ref);
  const next = activateTab(reopened === open.ref ? layout : updateTabRef(layout, open.id, reopened), open.id);
  return preview ? next : pinTab(next, open.id);
}

/** Open `ref` as a tab, or show the tab already open for it. */
export function openTab(layout: WorkspaceLayout, ref: TabRef, opts: OpenTabOptions = {}): WorkspaceLayout {
  const existing = findOpen(layout, ref);
  if (existing) return showTabAs(layout, existing.tab, ref, opts.preview);
  const groups = allGroups(layout.root);
  const target =
    (opts.groupId ? groups.find((g) => g.id === opts.groupId) : undefined) ??
    groups.find((g) => g.id === layout.focusedGroupId) ??
    groups[0];
  const tab = makeTab(ref, { preview: opts.preview });
  const next = updateGroup(layout, target.id, (g) => {
    const tabs = [...g.tabs];
    const previewIndex = opts.preview ? tabs.findIndex((t) => t.preview) : -1;
    if (previewIndex >= 0) {
      tabs[previewIndex] = tab;
    } else {
      const activeIndex = tabs.findIndex((t) => t.id === g.activeTabId);
      tabs.splice(activeIndex >= 0 ? activeIndex + 1 : tabs.length, 0, tab);
    }
    const { side: _side, ...rest } = g;
    return { ...rest, tabs, activeTabId: tab.id };
  });
  return fixLayout({ ...next, focusedGroupId: target.id, ...(isSideGroup(target) ? { sideHidden: false } : {}) });
}

/** The tab that becomes active when the active one closes: its right
 *  neighbour, else its left one. */
function neighbourOf(tabs: Tab[], index: number): string | null {
  return tabs[index + 1]?.id ?? tabs[index - 1]?.id ?? null;
}

export function closeTab(layout: WorkspaceLayout, tabId: string): WorkspaceLayout {
  const hit = findTabById(layout.root, tabId);
  if (!hit) return layout;
  const { group } = hit;
  const index = group.tabs.findIndex((t) => t.id === tabId);
  const tabs = group.tabs.filter((t) => t.id !== tabId);
  // The workspace's last chat: its place stays, offering a new one.
  const lastChat =
    isChatRef(hit.tab.ref) &&
    !allGroups(layout.root).some((g) => g.tabs.some((t) => t.id !== tabId && isChatRef(t.ref)));
  const next = updateGroup(layout, group.id, (g) => ({
    ...g,
    tabs,
    activeTabId: g.activeTabId === tabId ? neighbourOf(g.tabs, index) : g.activeTabId,
    ...(lastChat && tabs.length === 0 ? { main: true } : {}),
  }));
  if (lastChat && tabs.length > 0) {
    // What was left beside the chat in its group now belongs to the side
    // panel; the chat's place opens on the left.
    const fixed = fixLayout(next);
    const placeholder = emptyGroup({ main: true });
    const withPlace = insertBeside(fixed, fixed.root.id, 'left', placeholder, 1 - (fixed.sideSize ?? DEFAULT_SIDE_SIZE));
    return { ...withPlace, focusedGroupId: placeholder.id };
  }
  const fixed = fixLayout(next);
  // The group went away with its last tab: focus what it sat beside.
  if (!findGroup(fixed.root, group.id) && layout.focusedGroupId === group.id) {
    const chatGroup = allGroups(fixed.root).find(hasChat);
    if (chatGroup) return { ...fixed, focusedGroupId: chatGroup.id };
  }
  return fixed;
}

/** Close every tab `keep` rejects (sessions archived elsewhere, say). */
export function pruneTabs(layout: WorkspaceLayout, keep: (ref: TabRef) => boolean): WorkspaceLayout {
  let next = layout;
  for (const group of allGroups(layout.root)) {
    for (const tab of group.tabs) if (!keep(tab.ref)) next = closeTab(next, tab.id);
  }
  return next;
}

/** Change what a tab shows in place (a file flipped between edit and diff).
 *  If another tab already shows the new ref, that one closes, so a key stays
 *  unique. */
export function updateTabRef(layout: WorkspaceLayout, tabId: string, ref: TabRef): WorkspaceLayout {
  const hit = findTabById(layout.root, tabId);
  if (!hit) return layout;
  const duplicate = findTabByKey(layout.root, tabKey(ref));
  let next = updateGroup(layout, hit.group.id, (g) => ({
    ...g,
    tabs: g.tabs.map((t) => (t.id === tabId ? { ...t, ref } : t)),
  }));
  if (duplicate && duplicate.tab.id !== tabId) next = closeTab(next, duplicate.tab.id);
  return fixLayout(next);
}

function axisOf(edge: Edge): SplitDirection {
  return edge === 'left' || edge === 'right' ? 'row' : 'column';
}

/** Put `group` on `edge` of the node `targetId`, taking `size` of its room. */
/** Put `added` (a group, or a whole subtree) on `edge` of the node `targetId`,
 *  taking `size` of the room they then share. A group added is focused. */
function insertBeside(
  layout: WorkspaceLayout,
  targetId: string,
  edge: Edge,
  added: LayoutNode,
  size: number,
): WorkspaceLayout {
  const direction = axisOf(edge);
  const before = edge === 'left' || edge === 'top';
  const parent = parentOf(layout.root, targetId);
  let root: LayoutNode;
  if (parent && parent.direction === direction) {
    const index = parent.children.findIndex((c) => c.id === targetId);
    const targetSize = parent.sizes[index] ?? 1 / parent.children.length;
    const children = [...parent.children];
    const sizes = [...parent.sizes];
    sizes[index] = targetSize * (1 - size);
    children.splice(before ? index : index + 1, 0, added);
    sizes.splice(before ? index : index + 1, 0, targetSize * size);
    root = replaceNode(layout.root, parent.id, { ...parent, children, sizes }) ?? added;
  } else {
    const node = findNode(layout.root, targetId);
    if (!node) return layout;
    const split: Split = {
      type: 'split',
      id: newId('s'),
      direction,
      children: before ? [added, node] : [node, added],
      sizes: before ? [size, 1 - size] : [1 - size, size],
    };
    root = replaceNode(layout.root, targetId, split) ?? split;
  }
  const focusedGroupId = added.type === 'group' ? added.id : layout.focusedGroupId;
  return fixLayout({ ...layout, root, focusedGroupId });
}

function findNode(node: LayoutNode, id: string): LayoutNode | null {
  if (node.id === id) return node;
  if (node.type === 'group') return null;
  for (const child of node.children) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

/** Open `ref` in a new group on `edge` of `groupId`. Returns the new group's
 *  id with the layout. An already-open ref is shown where it is instead. */
export function splitWith(
  layout: WorkspaceLayout,
  groupId: string,
  edge: Edge,
  ref: TabRef,
  size = 0.5,
): { layout: WorkspaceLayout; groupId: string } {
  const existing = findTabByKey(layout.root, tabKey(ref));
  if (existing) return { layout: activateTab(layout, existing.tab.id), groupId: existing.group.id };
  const tab = makeTab(ref);
  const group: Group = { ...emptyGroup(), tabs: [tab], activeTabId: tab.id };
  return { layout: insertBeside(layout, groupId, edge, group, size), groupId: group.id };
}

/** Move a tab into another group at `index` (the end by default). */
export function moveTab(layout: WorkspaceLayout, tabId: string, toGroupId: string, index?: number): WorkspaceLayout {
  const hit = findTabById(layout.root, tabId);
  const target = findGroup(layout.root, toGroupId);
  if (!hit || !target) return layout;
  const tab = hit.tab;
  const fromIndex = hit.group.tabs.findIndex((t) => t.id === tabId);
  let next = updateGroup(layout, hit.group.id, (g) => ({
    ...g,
    tabs: g.tabs.filter((t) => t.id !== tabId),
    activeTabId: g.activeTabId === tabId ? neighbourOf(g.tabs, fromIndex) : g.activeTabId,
  }));
  next = updateGroup(next, toGroupId, (g) => {
    const tabs = [...g.tabs];
    const at = index === undefined ? tabs.length : Math.max(0, Math.min(index, tabs.length));
    tabs.splice(at, 0, tab);
    return { ...g, tabs, activeTabId: tab.id };
  });
  return fixLayout({ ...next, focusedGroupId: toGroupId });
}

/** Take a tab out of its group and give it a new group on `edge` of
 *  `targetGroupId` (dropping a tab on a group's edge). */
export function splitWithTab(layout: WorkspaceLayout, tabId: string, targetGroupId: string, edge: Edge): WorkspaceLayout {
  const hit = findTabById(layout.root, tabId);
  if (!hit || !findGroup(layout.root, targetGroupId)) return layout;
  // Splitting a group with its own only tab would leave nothing behind.
  if (hit.group.id === targetGroupId && hit.group.tabs.length === 1) return layout;
  const fromIndex = hit.group.tabs.findIndex((t) => t.id === tabId);
  const removed = updateGroup(layout, hit.group.id, (g) => ({
    ...g,
    tabs: g.tabs.filter((t) => t.id !== tabId),
    activeTabId: g.activeTabId === tabId ? neighbourOf(g.tabs, fromIndex) : g.activeTabId,
  }));
  const group: Group = { ...emptyGroup(), tabs: [hit.tab], activeTabId: hit.tab.id };
  // Insert first, then tidy: tidying first could drop the target's parent.
  return insertBeside(removed, targetGroupId, edge, group, 0.5);
}

export function resizeSplit(layout: WorkspaceLayout, splitId: string, sizes: number[]): WorkspaceLayout {
  const node = findNode(layout.root, splitId);
  if (!node || node.type !== 'split' || sizes.length !== node.children.length) return layout;
  const fixedSizes = normalizeSizes(sizes);
  const root = replaceNode(layout.root, splitId, { ...node, sizes: fixedSizes }) ?? layout.root;
  const next: WorkspaceLayout = { ...layout, root };
  // A row ending in the side panel: remember its share for next time.
  const last = node.children[node.children.length - 1];
  if (node.direction === 'row' && last.type === 'group' && isSideGroup(last)) {
    next.sideSize = fixedSizes[fixedSizes.length - 1];
  }
  return next;
}

export function setMaximized(layout: WorkspaceLayout, groupId: string | null): WorkspaceLayout {
  if (groupId === null) {
    if (!layout.maximizedGroupId) return layout;
    const { maximizedGroupId: _gone, ...rest } = layout;
    return rest;
  }
  if (!findGroup(layout.root, groupId)) return layout;
  return { ...layout, maximizedGroupId: groupId, focusedGroupId: groupId };
}

/** Put a side group at the far right of the workspace. */
function appendSideGroup(layout: WorkspaceLayout, group: Group): WorkspaceLayout {
  const size = layout.sideSize ?? DEFAULT_SIDE_SIZE;
  return insertBeside(layout, layout.root.id, 'right', group, size);
}

/** The window's one action: show or hide the side panel. With nothing in it,
 *  showing it opens `first`, or an empty group that lists what can be opened. */
export function toggleSide(layout: WorkspaceLayout, first?: TabRef): WorkspaceLayout {
  const sides = sideGroups(layout.root);
  if (sides.length === 0) {
    if (first) return openBeside(layout, first, layout.focusedGroupId);
    return { ...appendSideGroup(layout, emptyGroup({ side: true })), sideHidden: false };
  }
  if (layout.sideHidden) return { ...layout, sideHidden: false };
  const next: WorkspaceLayout = { ...layout, sideHidden: true };
  const focused = findGroup(layout.root, layout.focusedGroupId);
  if (focused && isSideGroup(focused)) {
    const chatGroup = allGroups(layout.root).find((g) => !isSideGroup(g));
    if (chatGroup) next.focusedGroupId = chatGroup.id;
  }
  if (next.maximizedGroupId && sides.some((g) => g.id === next.maximizedGroupId)) {
    delete next.maximizedGroupId;
  }
  return next;
}

function groupBeside(layout: WorkspaceLayout, source: Group): Group | null {
  const rects = groupRects(layout.root);
  const from = rects.get(source.id);
  if (!from) return null;
  const eps = 1e-6;
  const placed = allGroups(layout.root).flatMap((group) => {
    const rect = rects.get(group.id);
    return rect && group.id !== source.id ? [{ group, rect }] : [];
  });
  const right = placed
    .filter(({ rect }) => rect.x >= from.x + from.w - eps)
    .sort((a, b) => a.rect.x - b.rect.x || Math.abs(a.rect.y - from.y) - Math.abs(b.rect.y - from.y));
  const below = placed
    .filter(({ rect }) => rect.y >= from.y + from.h - eps)
    .sort((a, b) => a.rect.y - b.rect.y || Math.abs(a.rect.x - from.x) - Math.abs(b.rect.x - from.x));
  return (right[0] ?? below[0])?.group ?? null;
}

/**
 * Open `ref` beside the group a link was clicked in. The one path every link
 * in a chat takes (a task, a session, a file, a diff, the Changes view):
 *  - already open somewhere: show it there (a session open as a chat too);
 *  - a group on the source's right (else below it), chats or not: a tab
 *    there;
 *  - none, the source being the right-hand one or in the side panel: a tab in
 *    the source;
 *  - a chat's group alone: a new group on its right.
 * A hidden side panel comes back. A chat opens as a second chat group beside
 * the source.
 */
export function openBeside(
  layout: WorkspaceLayout,
  ref: TabRef,
  fromGroupId: string,
  opts: { preview?: boolean } = {},
): WorkspaceLayout {
  const existing = findOpen(layout, ref);
  if (existing) return showTabAs(layout, existing.tab, ref, opts.preview);
  const source = findGroup(layout.root, fromGroupId) ?? findGroup(layout.root, layout.focusedGroupId);
  if (!source) return openTab(layout, ref, opts);
  if (isChatRef(ref)) return splitWith(layout, source.id, 'right', ref).layout;
  const takesTab = allGroups(layout.root).length > 1 || isSideGroup(source);
  const target = groupBeside(layout, source) ?? (takesTab ? source : null);
  if (target) {
    const next = openTab(layout, ref, { ...opts, groupId: target.id });
    return isSideGroup(target) ? { ...next, sideHidden: false } : next;
  }
  const tab = makeTab(ref, { preview: opts.preview });
  const group: Group = { ...emptyGroup(), tabs: [tab], activeTabId: tab.id };
  return { ...appendSideGroup(layout, group), sideHidden: false };
}

/**
 * Open `ref` in `groupId` itself: what a strip's + menu (or an empty side
 * group's tiles) asked for shows in that strip. A tab already open in another
 * group moves here rather than being shown over there. Not for chats, which
 * go where chats go.
 */
export function openInGroup(layout: WorkspaceLayout, ref: TabRef, groupId: string): WorkspaceLayout {
  const target = findGroup(layout.root, groupId);
  if (!target) return openTab(layout, ref);
  const existing = findTabByKey(layout.root, tabKey(ref));
  if (!existing) return openTab(layout, ref, { groupId });
  if (existing.group.id !== groupId) {
    const active = target.tabs.findIndex((t) => t.id === target.activeTabId);
    layout = moveTab(layout, existing.tab.id, groupId, active >= 0 ? active + 1 : undefined);
  } else {
    layout = activateTab(layout, existing.tab.id);
  }
  return pinTab(layout, existing.tab.id);
}

/**
 * Open `ref` (a chat, or a new one) where chats go: in `preferGroupId` when
 * that group holds chats or keeps their place, else in the focused chat group,
 * the first one, the chat placeholder, or a group of its own on the left.
 */
function openWhereChatsGo(layout: WorkspaceLayout, ref: TabRef, preferGroupId?: string): WorkspaceLayout {
  const groups = allGroups(layout.root);
  const preferred = preferGroupId ? groups.find((g) => g.id === preferGroupId) : undefined;
  if (preferred && !isSideGroup(preferred)) return openTab(layout, ref, { groupId: preferred.id });
  const focused = groups.find((g) => g.id === layout.focusedGroupId);
  const chatGroup = (focused && hasChat(focused) ? focused : undefined) ?? groups.find(hasChat);
  if (chatGroup) return openTab(layout, ref, { groupId: chatGroup.id });
  const emptyMain = groups.find((g) => g.tabs.length === 0 && !g.side);
  if (emptyMain) return openTab(layout, ref, { groupId: emptyMain.id });
  const tab = makeTab(ref);
  const group: Group = { ...emptyGroup(), tabs: [tab], activeTabId: tab.id };
  return insertBeside(layout, layout.root.id, 'left', group, 1 - (layout.sideSize ?? DEFAULT_SIDE_SIZE));
}

/**
 * Make `instanceId`'s chat the focused tab: focus it when it is open, else open
 * it as another tab in the focused chat group (or the first one). With no chat
 * at all it takes the chat placeholder, or a group of its own on the left.
 * Shown in the side panel until now, it leaves it rather than show twice.
 */
export function ensureChat(layout: WorkspaceLayout, instanceId: string): WorkspaceLayout {
  const ref: TabRef = { kind: 'chat', instanceId };
  const existing = findTabByKey(layout.root, tabKey(ref));
  if (existing) return activateTab(layout, existing.tab.id);
  const peek = findTabByKey(layout.root, tabKey({ kind: 'session', instanceId }));
  return openWhereChatsGo(peek ? closeTab(layout, peek.tab.id) : layout, ref);
}

/** `instanceId` in the tab `replacedId` has, if that is open. */
export function takeChatPlace(layout: WorkspaceLayout, replacedId: string, instanceId: string): WorkspaceLayout {
  const replaced = findTabByKey(layout.root, tabKey({ kind: 'chat', instanceId: replacedId }));
  return replaced ? updateTabRef(layout, replaced.tab.id, { kind: 'chat', instanceId }) : layout;
}

/** A new chat to write, as a tab: in the group `fromGroupId` when that holds
 *  chats, else where chats go. With `here` (a strip's + menu, the side
 *  panel's Chat tile) it opens in that group whatever it holds, which makes a
 *  side group a chat group. Started from a task, it opens with that task (and
 *  the sub-tasks chosen to ride along) picked. With `side` it is part of the
 *  side panel, beside the chat rather than one more of them. */
export function openNewChat(
  layout: WorkspaceLayout,
  fromGroupId: string,
  opts: { here?: boolean; side?: boolean; taskId?: string; subtaskIds?: string[] } = {},
): WorkspaceLayout {
  const ref: TabRef = {
    kind: 'new-chat',
    draftId: newId('d'),
    ...(opts.side ? { side: true } : {}),
    ...(opts.taskId ? { taskId: opts.taskId } : {}),
    ...(opts.taskId && opts.subtaskIds?.length ? { subtaskIds: opts.subtaskIds } : {}),
  };
  const from = findGroup(layout.root, fromGroupId);
  if (opts.here && from && (!opts.side || isSideGroup(from))) return openTab(layout, ref, { groupId: from.id });
  if (opts.side) return openBeside(layout, ref, fromGroupId);
  return openWhereChatsGo(layout, ref, fromGroupId);
}

/** Unlike {@link openNewChat}, goes back to an open new chat with nothing
 *  written in it when there is one. */
export function showNewChat(
  layout: WorkspaceLayout,
  hasDraft: (draftId: string) => boolean,
  { side = false }: { side?: boolean } = {},
): WorkspaceLayout {
  const blank = findTab(
    layout.root,
    ({ ref }) => ref.kind === 'new-chat' && !!ref.side === side && !ref.taskId && !hasDraft(ref.draftId),
  );
  const next = blank ? activateTab(layout, blank.tab.id) : openNewChat(layout, layout.focusedGroupId, { side });
  return next.maximizedGroupId === next.focusedGroupId ? next : setMaximized(next, null);
}

/** The new chat in `tabId` started its session: the tab becomes that session,
 *  in place. */
export function startChat(layout: WorkspaceLayout, tabId: string, instanceId: string): WorkspaceLayout {
  const hit = findTabById(layout.root, tabId);
  if (hit?.tab.ref.kind !== 'new-chat') return layout;
  return updateTabRef(layout, tabId, { kind: hit.tab.ref.side ? 'session' : 'chat', instanceId });
}

/** The same tree with fresh ids, to join another layout. */
function withFreshIds(node: LayoutNode): LayoutNode {
  if (node.type === 'split') return { ...node, id: newId('s'), children: node.children.map(withFreshIds) };
  const tabs = node.tabs.map((t) => ({ ...t, id: newId('t') }));
  const active = node.tabs.findIndex((t) => t.id === node.activeTabId);
  return { ...node, id: newId('g'), tabs, activeTabId: tabs[active]?.id ?? tabs[0]?.id ?? null };
}

/**
 * What the new-session page's side panel had open, carried into the
 * workspace of the session it started: every tab `keep` allows that `into`
 * doesn't show already. Into a workspace without a side panel they come as
 * the page had them, groups and all; else they join its first side group.
 * Either way the side panel shows, on the tab that was in view, and focus
 * stays where it was.
 */
export function carrySidePanel(
  into: WorkspaceLayout,
  from: WorkspaceLayout,
  keep: (ref: TabRef) => boolean,
): WorkspaceLayout {
  const carried = pruneTabs(
    from,
    (ref) => !isChatRef(ref) && keep(ref) && !findTabByKey(into.root, tabKey(ref)),
  );
  const tabs = allGroups(carried.root).flatMap((g) => g.tabs);
  if (tabs.length === 0) return into;
  const sides = sideGroups(into.root);
  let next: WorkspaceLayout;
  if (sides.length === 0) {
    const size = into.sideSize ?? from.sideSize ?? DEFAULT_SIDE_SIZE;
    next = insertBeside(into, into.root.id, 'right', withFreshIds(carried.root), size);
  } else {
    const inView = findGroup(carried.root, carried.focusedGroupId)?.activeTabId ?? null;
    const added = tabs.map((t) => makeTab(t.ref));
    const shown = added[Math.max(0, tabs.findIndex((t) => t.id === inView))];
    next = fixLayout(
      updateGroup(into, sides[0].id, (g) => ({ ...g, tabs: [...g.tabs, ...added], activeTabId: shown.id })),
    );
  }
  return fixLayout({ ...next, focusedGroupId: into.focusedGroupId, sideHidden: false });
}

/** What is drawn: the maximized group alone, or the tree without the side
 *  panel's groups while it is hidden. Never empty. */
export function visibleRoot(layout: WorkspaceLayout): LayoutNode {
  if (layout.maximizedGroupId) {
    const group = findGroup(layout.root, layout.maximizedGroupId);
    if (group) return group;
  }
  if (!layout.sideHidden) return layout.root;
  return normalizeNode(layout.root, (g) => !isSideGroup(g)) ?? layout.root;
}
