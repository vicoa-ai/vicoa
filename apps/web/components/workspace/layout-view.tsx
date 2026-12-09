'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useRouter } from 'next/navigation';
import useSWR from 'swr';
import {
  ChevronDown,
  GitCompareArrows,
  ListTodo,
  ListTree,
  Maximize2,
  Menu,
  MessageCircle,
  Minimize2,
  PanelRight,
  Plus,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { getSessionTitle } from '@/components/dashboard/session-display';
import { CLOSED_STATUSES } from '@/components/dashboard/session-grouping';
import { newSessionHref, type NewSessionTarget } from '@/components/dashboard/new-session-button';
import { StatusIcon } from '@/components/dashboard/task-ui';
import { DesktopCollapsedLead, DesktopWindowControlsSpacer } from '@/components/desktop/window-chrome';
import { PANEL_BG, TAB_SCROLL_STYLE } from '@/components/files-git-panel/styles';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { isClosedStatus } from '@/app/dashboard/tasks/task-views';
import { DRAG_REGION, NO_DRAG } from '@/lib/app-region';
import type { AgentInstanceResponse, TaskResponse } from '@/lib/backend-api';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { useDashboardNavigation } from '@/lib/contexts/dashboard-navigation-context';
import { comboKeycaps, getShortcutCombo, type ShortcutId } from '@/lib/desktop-shortcuts';
import { useMessageStoreEntry } from '@/lib/hooks/use-message-store-entry';
import { getDesktopConfig } from '@/lib/runtime-config';
import { cn } from '@/lib/utils';
import {
  activateTab,
  activeTab,
  allGroups,
  findGroup,
  focusGroup,
  hasChat,
  isSideGroup,
  pinTab,
  resizeSplit,
  setMaximized,
  sideGroups,
  sideVisible,
  toggleSide,
  visibleRoot,
  type Group,
  type LayoutNode,
  type Split,
  type Tab,
  type TabRef,
} from '@/lib/workspace/layout';
import { requestOpenSession } from '@/lib/workspace/session-signals';
import { workspaceOfRow } from '@/lib/workspace/workspace-key';
import {
  BodyDropIndicator,
  TabDndProvider,
  useBodyDrop,
  useDropTarget,
  useStripDrop,
  useTabDrag,
} from './tab-dnd';
import { tabKind } from './tab-kinds';
import { useWorkspaceWidth } from './use-workspace-width';
import { BodyCoveredProvider, GroupIdProvider, useWorkspace } from './workspace-context';

/** Which outer edges of the workspace a node touches: the top-left strip
 *  holds the sidebar controls, the top-right one the side panel toggle and
 *  the room a frameless window's own buttons need. */
interface Corner {
  top: boolean;
  left: boolean;
  right: boolean;
}

/** A chat never gets narrower than this; other groups than these. */
const CHAT_MIN_PX = 400;
const GROUP_MIN_PX = 220;
const GROUP_MIN_HEIGHT_PX = 120;

function containsChat(node: LayoutNode): boolean {
  return node.type === 'group' ? hasChat(node) : node.children.some(containsChat);
}

function minSize(node: LayoutNode, row: boolean): number {
  if (!row) return GROUP_MIN_HEIGHT_PX;
  return containsChat(node) ? CHAT_MIN_PX : GROUP_MIN_PX;
}

/** On a window too narrow for groups side by side: the groups a strip
 *  stands for, folded into it, and whether there is room for more than the
 *  tab in view. */
interface Folded {
  groups: Group[];
  phone: boolean;
}

/** The workspace's groups and splits, as the layout says to draw them. */
export function LayoutView() {
  const { layout } = useWorkspace();
  const width = useWorkspaceWidth();
  if (width !== 'wide') return <NarrowLayout phone={width === 'phone'} />;
  const root = visibleRoot(layout);
  return (
    <TabDndProvider>
      <NodeView node={root} corner={{ top: true, left: true, right: true }} multi={root.type === 'split'} />
    </TabDndProvider>
  );
}

function NodeView({ node, corner, multi }: { node: LayoutNode; corner: Corner; multi: boolean }) {
  if (node.type === 'group') return <GroupView group={node} corner={corner} multi={multi} />;
  return <SplitView split={node} corner={corner} multi={multi} />;
}

function childCorner(corner: Corner, row: boolean, index: number, count: number): Corner {
  if (row) {
    return { top: corner.top, left: corner.left && index === 0, right: corner.right && index === count - 1 };
  }
  return { top: corner.top && index === 0, left: corner.left, right: corner.right };
}

function SplitView({ split, corner, multi }: { split: Split; corner: Corner; multi: boolean }) {
  const { update } = useWorkspace();
  const containerRef = useRef<HTMLDivElement>(null);
  // Sizes while a divider is dragged; written to the layout on release.
  const [dragSizes, setDragSizes] = useState<number[] | null>(null);
  const sizes = dragSizes ?? split.sizes;
  const row = split.direction === 'row';

  const startDrag = (index: number, event: ReactPointerEvent) => {
    const el = containerRef.current;
    if (!el) return;
    event.preventDefault();
    const rect = el.getBoundingClientRect();
    const total = row ? rect.width : rect.height;
    if (total <= 0) return;
    const start = row ? event.clientX : event.clientY;
    const base = [...sizes];
    const pair = (base[index] ?? 0) + (base[index + 1] ?? 0);
    const minA = minSize(split.children[index], row) / total;
    const minB = minSize(split.children[index + 1], row) / total;
    let latest = base;
    const move = (e: PointerEvent) => {
      const delta = ((row ? e.clientX : e.clientY) - start) / total;
      const a = Math.max(minA, Math.min(pair - minB, (base[index] ?? 0) + delta));
      latest = [...base];
      latest[index] = a;
      latest[index + 1] = pair - a;
      setDragSizes(latest);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setDragSizes(null);
      if (latest !== base) update((l) => resizeSplit(l, split.id, latest));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <div ref={containerRef} className={cn('flex h-full min-h-0 w-full min-w-0', row ? 'flex-row' : 'flex-col')}>
      {split.children.map((child, i) => (
        <Fragment key={child.id}>
          {i > 0 && (
            <div
              role="separator"
              aria-orientation={row ? 'vertical' : 'horizontal'}
              aria-label="Resize"
              onPointerDown={(e) => startDrag(i - 1, e)}
              // Above the keep-alive terminal layer (z-45), below dialogs.
              className={cn(
                "relative z-[46] shrink-0 bg-border transition-colors hover:bg-muted-foreground/60 before:absolute before:content-['']",
                row
                  ? 'w-px cursor-col-resize before:inset-y-0 before:-left-1 before:-right-1'
                  : 'h-px cursor-row-resize before:inset-x-0 before:-top-1 before:-bottom-1',
              )}
              style={NO_DRAG}
            />
          )}
          <div
            className="relative flex min-h-0 min-w-0"
            style={{
              flex: `${sizes[i] ?? 1} 1 0px`,
              ...(row ? { minWidth: minSize(child, true) } : { minHeight: minSize(child, false) }),
            }}
          >
            <NodeView node={child} corner={childCorner(corner, row, i, split.children.length)} multi={multi} />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

function GroupView({
  group,
  corner,
  multi,
  folded,
}: {
  group: Group;
  corner: Corner;
  multi: boolean;
  folded?: Folded;
}) {
  const ws = useWorkspace();
  const tab = activeTab(group);
  const [actionsEl, setActionsEl] = useState<HTMLDivElement | null>(null);
  // A chat, or the place one goes (the workspace's last chat closed), draws
  // on the chat's surface; everything else on the panel's.
  const chatActive = tab ? tab.ref.kind === 'chat' : !isSideGroup(group);
  const Body = tab ? tabKind(tab.ref).Body : null;
  const bodyDropRef = useBodyDrop(group.id);
  const dropZone = useDropTarget(group.id);
  const focus = () => {
    if (ws.layout.focusedGroupId !== group.id) ws.update((l) => focusGroup(l, group.id));
  };
  return (
    <div
      className="flex h-full min-h-0 w-full min-w-0 flex-col"
      onPointerDownCapture={focus}
      onFocusCapture={focus}
      // Not a chat: ⌘F belongs to what is shown here, not the chat's find.
      data-files-panel={chatActive ? undefined : ''}
      style={chatActive ? undefined : { backgroundColor: PANEL_BG }}
    >
      <GroupIdProvider value={group.id}>
        <TabStrip
          group={group}
          corner={corner}
          multi={multi}
          folded={folded}
          chatActive={chatActive}
          onActionsEl={setActionsEl}
        />
        <div ref={bodyDropRef} className="relative min-h-0 flex-1">
          {tab && Body ? <Body key={tab.id} tab={tab} actionsContainer={actionsEl} /> : <EmptyGroup group={group} />}
          <BodyDropIndicator zone={dropZone} />
        </div>
      </GroupIdProvider>
    </div>
  );
}

function TabStrip({
  group,
  corner,
  multi,
  folded,
  chatActive,
  onActionsEl,
}: {
  group: Group;
  corner: Corner;
  multi: boolean;
  folded?: Folded;
  chatActive: boolean;
  onActionsEl: (el: HTMLDivElement | null) => void;
}) {
  const ws = useWorkspace();
  const { openSidebar } = useDashboardNavigation();
  // Folded, the strip lists the tabs of every group it stands for; the one
  // in view is this group's active tab.
  const entries = useMemo(
    () => (folded?.groups ?? [group]).flatMap((g) => g.tabs.map((tab) => ({ tab, group: g }))),
    [folded?.groups, group],
  );
  const phone = folded?.phone === true;
  const shown = phone ? entries.filter((e) => e.tab.id === group.activeTabId) : entries;
  // One chat alone reads like the chat header always has: its title, no tab.
  // On a phone every tab reads that way, with a count of the others.
  const titleMode = phone || (entries.length === 1 && entries[0].tab.ref.kind === 'chat');
  const [tabsEl, setTabsEl] = useState<HTMLDivElement | null>(null);
  const overflowing = useOverflowing(tabsEl, folded !== undefined && !phone);
  const maximized = ws.layout.maximizedGroupId === group.id;
  const stripDropRef = useStripDrop(group.id);
  const stripDrop = useDropTarget(group.id)?.kind === 'strip';
  const topLeft = corner.top && corner.left;
  const topRight = corner.top && corner.right;
  return (
    // The strips run along the window's top edge: a drag region on desktop,
    // with every control opting out.
    <div
      ref={stripDropRef}
      data-strip-group={group.id}
      style={DRAG_REGION}
      className={cn(
        'flex h-12 flex-shrink-0 items-center gap-1 pr-2 transition-colors',
        stripDrop && 'bg-primary/10',
        chatActive ? 'pl-2 xl:pl-6' : 'border-b border-border pl-1.5',
        topLeft && !chatActive && 'pl-2',
      )}
    >
      {topLeft && (
        <>
          <DesktopCollapsedLead />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            style={NO_DRAG}
            className="h-8 w-8 flex-shrink-0 xl:hidden"
            onClick={openSidebar}
            title="Open sidebar"
          >
            <Menu className="h-5 w-5" />
            <span className="sr-only">Open sidebar</span>
          </Button>
        </>
      )}
      {/* Tabs narrow to share the strip, and scroll once they are as narrow
          as they go; "+" stays right after them, and what is left of the
          strip still drags the window. */}
      <div ref={setTabsEl} className={cn('flex min-w-0 items-center gap-0.5 overflow-x-auto', TAB_SCROLL_STYLE)}>
        {shown.map(({ tab, group: owner }) => (
          <TabButton
            key={tab.id}
            tab={tab}
            group={owner}
            titleMode={titleMode}
            active={owner.id === group.id && group.activeTabId === tab.id}
          />
        ))}
      </div>
      {/* Folded: the tabs that don't fit, or on a phone all but the one in
          view, are a menu away. */}
      {(phone ? entries.length > 1 : overflowing) && (
        <TabSwitcher entries={entries} group={group} count={phone ? entries.length : null} />
      )}
      <PlusMenu group={group} />
      <div className="min-w-2 flex-1 self-stretch" />
      {/* A chat's own actions (setup progress, ⋯, people, Share, the summary
          card) are drawn into this box by the chat itself. */}
      <div ref={onActionsEl} style={NO_DRAG} className="flex shrink-0 items-center empty:hidden" />
      {!folded && !chatActive && (multi || maximized) && (
        <StripButton
          label={maximized ? 'Restore' : 'Maximize'}
          onClick={() => ws.update((l) => setMaximized(l, maximized ? null : group.id))}
        >
          {maximized ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
        </StripButton>
      )}
      {topRight && <SidePanelToggle />}
      {topRight && <DesktopWindowControlsSpacer />}
    </div>
  );
}

function StripButton({
  label,
  active = false,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      style={NO_DRAG}
      className={cn(
        'inline-flex h-8 w-8 flex-shrink-0 cursor-pointer items-center justify-center rounded hover:bg-muted hover:text-foreground',
        active ? 'text-foreground' : 'text-muted-foreground',
      )}
    >
      {children}
    </button>
  );
}

function TabButton({
  tab,
  group,
  titleMode,
  active = group.activeTabId === tab.id,
}: {
  tab: Tab;
  group: Group;
  titleMode: boolean;
  /** The tab in view; in a folded strip only the shown group's counts. */
  active?: boolean;
}) {
  const ws = useWorkspace();
  const Label = tabKind(tab.ref).Label;
  const drag = useTabDrag(tab.id);
  const elRef = useRef<HTMLDivElement | null>(null);
  const setDragNode = drag.setNodeRef;
  const setRef = useCallback(
    (el: HTMLDivElement | null) => {
      elRef.current = el;
      setDragNode(el);
    },
    [setDragNode],
  );
  // The active tab, scrolled into a strip too full to show every tab.
  useEffect(() => {
    if (active) elRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);
  if (titleMode) {
    return (
      <div
        ref={setRef}
        data-tab-id={tab.id}
        {...drag.listeners}
        style={NO_DRAG}
        className={cn(
          'group/tab flex min-w-0 items-center gap-2 font-mono text-sm font-normal text-foreground',
          drag.isDragging && 'opacity-40',
        )}
      >
        <Label tab={tab} titleMode />
        {/* Read as a header, closable like any tab: the × shows on hover. */}
        <CloseTabButton tab={tab} className="opacity-0 focus-visible:opacity-60 group-hover/tab:opacity-60" />
      </div>
    );
  }
  const dirty = tab.ref.kind === 'file' && ws.dirtyPaths.has(tab.ref.path);
  return (
    <div
      ref={setRef}
      data-tab-id={tab.id}
      {...drag.listeners}
      style={NO_DRAG}
      onMouseDown={(e) => {
        // Middle click closes, as in a browser.
        if (e.button === 1) {
          e.preventDefault();
          ws.closeTab(tab.id);
        }
      }}
      className={cn(
        'group/tab flex h-8 min-w-[4.5rem] max-w-[15rem] items-center rounded-md font-mono text-xs',
        // The tab being looked at keeps its width; the others narrow first.
        active ? 'shrink-0 bg-foreground/[0.06] text-foreground' : 'text-muted-foreground hover:text-foreground',
        drag.isDragging && 'opacity-40',
      )}
    >
      <button
        type="button"
        onClick={() => ws.update((l) => activateTab(l, tab.id))}
        onDoubleClick={() => ws.update((l) => pinTab(l, tab.id))}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-1 pl-2.5 pr-1 [&>img]:shrink-0 [&>svg]:shrink-0"
      >
        <Label tab={tab} />
      </button>
      <CloseTabButton tab={tab} className="mr-1">
        {dirty ? (
          <>
            {/* Unsaved edits: a dot that turns into the close button on hover. */}
            <span className="block h-1.5 w-1.5 rounded-full bg-foreground/70 group-hover/tab:hidden" />
            <X className="hidden h-3 w-3 group-hover/tab:block" />
          </>
        ) : (
          <X className={cn('h-3 w-3', active ? 'opacity-60' : 'opacity-0 group-hover/tab:opacity-60')} />
        )}
      </CloseTabButton>
    </div>
  );
}

function CloseTabButton({ tab, className, children }: { tab: Tab; className?: string; children?: React.ReactNode }) {
  const ws = useWorkspace();
  return (
    <button
      type="button"
      // Closing a chat's tab only takes it off screen; the session goes on.
      aria-label="Close tab"
      title="Close tab"
      onClick={(e) => {
        e.stopPropagation();
        ws.closeTab(tab.id);
      }}
      className={cn(
        'flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted-foreground/20 hover:text-foreground',
        className,
      )}
    >
      {children ?? <X className="h-3 w-3" />}
    </button>
  );
}

function SidePanelToggle() {
  const ws = useWorkspace();
  const visible = sideVisible(ws.layout);
  // A chat-only workspace has a side panel only once a link opened one.
  if (!ws.identity.hasFolder && sideGroups(ws.layout.root).length === 0) return null;
  return (
    <StripButton
      label={visible ? 'Hide side panel' : 'Show side panel'}
      active={visible}
      onClick={() => ws.update(toggleSide)}
    >
      <PanelRight className="h-4 w-4" />
    </StripButton>
  );
}

// ── A narrow window ─────────────────────────────────────────────────────────

/** The element's content is wider than it shows (its tabs scroll). */
function useOverflowing(el: HTMLElement | null, enabled: boolean): boolean {
  const [overflowing, setOverflowing] = useState(false);
  useEffect(() => {
    if (!enabled || !el) {
      setOverflowing(false);
      return;
    }
    const check = () => setOverflowing(el.scrollWidth > el.clientWidth + 1);
    check();
    const resize = new ResizeObserver(check);
    resize.observe(el);
    const children = new MutationObserver(check);
    children.observe(el, { childList: true });
    return () => {
      resize.disconnect();
      children.disconnect();
    };
  }, [el, enabled]);
  return overflowing;
}

/** Every tab of a folded strip in a menu: a chevron where some don't fit, the
 *  number of tabs on a phone. */
function TabSwitcher({
  entries,
  group,
  count,
}: {
  entries: { tab: Tab; group: Group }[];
  group: Group;
  count: number | null;
}) {
  const ws = useWorkspace();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="All tabs"
          title="All tabs"
          style={NO_DRAG}
          className="inline-flex h-7 min-w-7 flex-shrink-0 cursor-pointer items-center justify-center rounded px-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          {count !== null ? (
            <span className="rounded border border-border px-1.5 font-mono text-[11px] leading-4">{count}</span>
          ) : (
            <ChevronDown className="h-4 w-4" />
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72 max-w-[90vw] font-mono">
        {entries.map(({ tab, group: owner }) => {
          const Label = tabKind(tab.ref).Label;
          const inView = owner.id === group.id && group.activeTabId === tab.id;
          return (
            <DropdownMenuItem
              key={tab.id}
              className={cn(
                'cursor-pointer gap-1.5 text-xs [&>img]:shrink-0 [&>svg]:shrink-0',
                inView ? 'text-foreground' : 'text-muted-foreground',
              )}
              onSelect={() => ws.update((l) => activateTab(l, tab.id))}
            >
              <Label tab={tab} />
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The workspace on a window too narrow for groups side by side: the groups
 * that hold chats fold into one strip, and the side panel's groups into
 * another, drawn over the chat from the right while the side panel is shown.
 * Opening something beside a chat shows it there; hiding the side panel, or a
 * click beside it, puts it away.
 */
function NarrowLayout({ phone }: { phone: boolean }) {
  const ws = useWorkspace();
  const groups = allGroups(ws.layout.root);
  const main = groups.filter((g) => !isSideGroup(g));
  const side = groups.filter(isSideGroup);
  const focused = findGroup(ws.layout.root, ws.layout.focusedGroupId);
  // Each strip shows the group last focused among its own, so working in the
  // side panel leaves the chat under it where it was.
  const lastMain = useRef<string | null>(null);
  const lastSide = useRef<string | null>(null);
  const pick = (list: Group[], last: string | null, own: boolean): Group | null =>
    (focused && own ? focused : list.find((g) => g.id === last)) ?? list[0] ?? null;
  const shownMain = pick(main, lastMain.current, focused !== null && !isSideGroup(focused));
  const shownSide = pick(side, lastSide.current, focused !== null && isSideGroup(focused));
  useEffect(() => {
    if (shownMain) lastMain.current = shownMain.id;
    if (shownSide) lastSide.current = shownSide.id;
  });
  // No chat group at all (only what the side panel held is left): that is
  // what the window shows.
  const base = shownMain ?? shownSide;
  const overlay = shownMain !== null && shownSide !== null && sideVisible(ws.layout);
  const corner: Corner = { top: true, left: true, right: true };
  return (
    <TabDndProvider>
      <BodyCoveredProvider value={overlay}>
        {base && (
          <GroupView group={base} corner={corner} multi={false} folded={{ groups: shownMain ? main : side, phone }} />
        )}
      </BodyCoveredProvider>
      {overlay && shownSide && (
        // Below dialogs and menus; the terminal layer (z-45) draws a side
        // terminal over its box in here.
        <div className="fixed inset-0 z-40">
          <div aria-hidden className="absolute inset-0 bg-black/30" onClick={() => ws.update(toggleSide)} />
          <div className="absolute inset-y-0 right-0 flex w-full max-w-[36rem] shadow-xl" style={{ backgroundColor: PANEL_BG }}>
            <GroupView
              group={shownSide}
              corner={{ top: true, left: false, right: true }}
              multi={false}
              folded={{ groups: side, phone }}
            />
          </div>
        </div>
      )}
    </TabDndProvider>
  );
}

// ── Opening things: the + menu and an empty group ───────────────────────────

/** A shortcut as keycap chips, on desktop only (the web leaves these keys to
 *  the browser). */
function ShortcutKeys({ id }: { id: ShortcutId }) {
  if (getDesktopConfig() === null) return null;
  return (
    <span className="ml-auto flex items-center gap-0.5 pl-4">
      {comboKeycaps(getShortcutCombo(id)).map((key) => (
        <kbd key={key} className="rounded border bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
          {key}
        </kbd>
      ))}
    </span>
  );
}

/** What "+" can open, and how: into this group when it is part of the side
 *  panel, beside it when it holds a chat (or keeps a chat's place). */
function useOpeners(group: Group) {
  const ws = useWorkspace();
  const router = useRouter();
  const entry = useMessageStoreEntry(ws.instanceId);
  const { recentInstances } = useAgentDashboard();
  const session = entry?.instance ?? recentInstances.find((r) => r.id === ws.instanceId) ?? null;
  const here = isSideGroup(group);
  const open = (ref: TabRef) => (here ? ws.openHere(ref, group.id) : ws.openBeside(ref, group.id));
  const { identity } = ws;
  // A new chat starts in this folder; a worktree goes through its repo, with
  // the worktree picked, as the sidebar's + does.
  const repoRoot = session?.instance_metadata?.repo_root ?? null;
  const target: NewSessionTarget | null = !identity.cwd
    ? null
    : session?.worktree_name && repoRoot
      ? {
          directory: repoRoot,
          machineId: identity.machineId,
          worktreePath: identity.cwd,
          worktreeBranch: session.worktree_name,
        }
      : { directory: identity.cwd, machineId: identity.machineId };
  return {
    folder: identity.hasFolder,
    canUseTerminal: ws.canUseTerminal,
    projectId: session?.project_id ?? null,
    linkedTaskId: session?.task_id ?? null,
    newChat: target ? () => router.push(newSessionHref(target)) : null,
    openChanges: () => open({ kind: 'changes' }),
    openFiles: () => open({ kind: 'files' }),
    openTerminal: () => ws.newTerminal(group.id),
    openTask: (taskId: string) => open({ kind: 'task', taskId }),
  };
}

/** The project's open tasks, the session's own first. */
function useTaskChoices(projectId: string | null, linkedTaskId: string | null, enabled: boolean) {
  const { api } = useAgentDashboard();
  const { data, isLoading } = useSWR(
    enabled && api ? ['workspace-task-choices', projectId ?? ''] : null,
    () => api?.listTasks(projectId ? { projectId } : {}) ?? [],
    { revalidateOnFocus: false },
  );
  const tasks = useMemo(() => {
    const open = (data ?? []).filter((t: TaskResponse) => !isClosedStatus(t.status));
    open.sort((a, b) => (a.id === linkedTaskId ? -1 : b.id === linkedTaskId ? 1 : 0));
    return open.slice(0, 30);
  }, [data, linkedTaskId]);
  return { tasks, loading: isLoading };
}

function TaskMenuItems({ projectId, linkedTaskId, onPick }: { projectId: string | null; linkedTaskId: string | null; onPick: (id: string) => void }) {
  const { tasks, loading } = useTaskChoices(projectId, linkedTaskId, true);
  if (loading && tasks.length === 0) {
    return <DropdownMenuItem disabled>Loading</DropdownMenuItem>;
  }
  if (tasks.length === 0) return <DropdownMenuItem disabled>No open tasks</DropdownMenuItem>;
  return (
    <>
      {tasks.map((task) => (
        <DropdownMenuItem key={task.id} className="cursor-pointer gap-2" onSelect={() => onPick(task.id)}>
          <StatusIcon status={task.status} className="h-3.5 w-3.5 shrink-0" />
          {task.identifier && <span className="shrink-0 text-muted-foreground">{task.identifier}</span>}
          <span className="max-w-64 truncate">{task.title}</span>
        </DropdownMenuItem>
      ))}
    </>
  );
}

function PlusMenu({ group }: { group: Group }) {
  const ws = useWorkspace();
  const o = useOpeners(group);
  // Someone else's session: nothing of the owner's to open here.
  if (!ws.isOwner) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Open a tab"
          title="Open a tab"
          style={NO_DRAG}
          className="ml-0.5 inline-flex h-7 w-7 flex-shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <Plus className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-[13rem] font-mono">
        {o.newChat && (
          <>
            <DropdownMenuItem className="cursor-pointer gap-2" onSelect={o.newChat}>
              <MessageCircle className="h-4 w-4 text-muted-foreground" />
              New chat
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {o.folder && (
          <DropdownMenuItem className="cursor-pointer gap-2" onSelect={o.openChanges}>
            <GitCompareArrows className="h-4 w-4 text-muted-foreground" />
            Changes
            <ShortcutKeys id="open-diff" />
          </DropdownMenuItem>
        )}
        {o.folder && (
          <DropdownMenuItem className="cursor-pointer gap-2" onSelect={o.openFiles}>
            <ListTree className="h-4 w-4 text-muted-foreground" />
            Files
            <ShortcutKeys id="open-files" />
          </DropdownMenuItem>
        )}
        {o.canUseTerminal && (
          <DropdownMenuItem className="cursor-pointer gap-2" onSelect={o.openTerminal}>
            <TerminalIcon className="h-4 w-4 text-muted-foreground" />
            Terminal
            <ShortcutKeys id="terminal-new" />
          </DropdownMenuItem>
        )}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger className="cursor-pointer gap-2">
            <ListTodo className="h-4 w-4 text-muted-foreground" />
            Task
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-h-80 overflow-y-auto font-mono custom-scrollbar">
            <TaskMenuItems projectId={o.projectId} linkedTaskId={o.linkedTaskId} onPick={o.openTask} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const EMPTY_ROW =
  'flex w-full cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-left font-mono text-sm text-foreground hover:bg-muted';

/** A group with nothing in it: what can be opened, as the + menu lists it. */
function EmptyGroup({ group }: { group: Group }) {
  if (!isSideGroup(group)) return <ChatPlace group={group} />;
  return <EmptySideGroup group={group} />;
}

/** The workspace's sessions, latest first, as the sidebar lists them. */
function useWorkspaceSessions(): AgentInstanceResponse[] {
  const { identity } = useWorkspace();
  const { recentInstances } = useAgentDashboard();
  return useMemo(
    () =>
      recentInstances
        .filter(
          (row) =>
            !CLOSED_STATUSES.has(row.status) && workspaceOfRow(row).key === identity.key,
        )
        .sort((a, b) => sessionTime(b) - sessionTime(a))
        .slice(0, 8),
    [recentInstances, identity.key],
  );
}

function sessionTime(row: AgentInstanceResponse): number {
  return new Date(row.latest_message_at || row.started_at).getTime();
}

/** Where the workspace's chats were, once the last one closed: a new chat, or
 *  one of the sessions already here. */
function ChatPlace({ group }: { group: Group }) {
  const router = useRouter();
  const o = useOpeners(group);
  const sessions = useWorkspaceSessions();
  return (
    <div className="custom-scrollbar flex h-full justify-center overflow-y-auto px-4 py-10">
      <div className="w-full max-w-sm space-y-1">
        {o.newChat && (
          <button type="button" className={EMPTY_ROW} onClick={o.newChat}>
            <Plus className="h-4 w-4 text-muted-foreground" />
            New chat
          </button>
        )}
        {sessions.length > 0 && (
          <>
            <p className="px-3 pb-1 pt-4 text-[0.8rem] font-normal text-muted-foreground">Sessions</p>
            {sessions.map((row) => (
              <button
                key={row.id}
                type="button"
                className={EMPTY_ROW}
                onClick={() => {
                  router.push(`/dashboard/sessions/${encodeURIComponent(row.id)}`);
                  requestOpenSession(row.id);
                }}
              >
                <AgentTypeIcon agentTypeName={row.agent_type_name ?? null} size={14} whiteForOpenAI />
                <span className="truncate">{getSessionTitle(row)}</span>
              </button>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

function EmptySideGroup({ group }: { group: Group }) {
  const ws = useWorkspace();
  const o = useOpeners(group);
  const { tasks } = useTaskChoices(o.projectId, o.linkedTaskId, ws.isOwner);
  if (!ws.isOwner) return null;
  return (
    <div className="custom-scrollbar flex h-full justify-center overflow-y-auto px-4 py-10">
      <div className="w-full max-w-xs space-y-1">
        {o.folder && (
          <button type="button" className={EMPTY_ROW} onClick={o.openChanges}>
            <GitCompareArrows className="h-4 w-4 text-muted-foreground" />
            Changes
            <ShortcutKeys id="open-diff" />
          </button>
        )}
        {o.folder && (
          <button type="button" className={EMPTY_ROW} onClick={o.openFiles}>
            <ListTree className="h-4 w-4 text-muted-foreground" />
            Files
            <ShortcutKeys id="open-files" />
          </button>
        )}
        {o.canUseTerminal && (
          <button type="button" className={EMPTY_ROW} onClick={o.openTerminal}>
            <TerminalIcon className="h-4 w-4 text-muted-foreground" />
            Terminal
            <ShortcutKeys id="terminal-new" />
          </button>
        )}
        {tasks.length > 0 && (
          <>
            <p className="px-3 pb-1 pt-4 text-[0.8rem] font-normal text-muted-foreground">Tasks</p>
            {tasks.slice(0, 8).map((task) => (
              <button key={task.id} type="button" className={EMPTY_ROW} onClick={() => o.openTask(task.id)}>
                <StatusIcon status={task.status} className="h-3.5 w-3.5 shrink-0" />
                {task.identifier && <span className="shrink-0 text-xs text-muted-foreground">{task.identifier}</span>}
                <span className="truncate">{task.title}</span>
              </button>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
