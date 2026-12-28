'use client';

import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useRouter } from 'next/navigation';
import {
  Bot,
  ChevronDown,
  Clock,
  FileDiff,
  Files as FilesIcon,
  Globe,
  ListTodo,
  Maximize2,
  MessageCircle,
  Minimize2,
  PanelRight,
  Plus,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { PageHeaderLead } from '@/components/dashboard/page-header-lead';
import { getSessionTitle } from '@/components/dashboard/session-display';
import { CLOSED_STATUSES } from '@/components/dashboard/session-grouping';
import {
  DesktopWindowControlsSpacer,
  WINDOW_CONTROLS_PX,
  useDesktopWindowControls,
} from '@/components/desktop/window-chrome';
import { PANEL_BG, TAB_SCROLL_STYLE } from '@/components/files-git-panel/styles';
import { BeforeChange } from '@/components/ui/before-change';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { FlipList } from '@/components/ui/flip-list';
import { Kbd } from '@/components/ui/kbd';
import { IconSwap } from '@/components/ui/icon-swap';
import { useChanged } from '@/lib/hooks/use-changed';
import { useFadeOnChange } from '@/lib/hooks/use-fade-on-change';
import { useLayoutHold } from '@/lib/hooks/use-layout-hold';
import { isAgentWorkspace } from '@/lib/agent-chat-paths';
import { DRAG_REGION, NO_DRAG } from '@/lib/app-region';
import type { AgentInstanceResponse } from '@/lib/backend-api';
import { focusPage } from '@/lib/browser/pages';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { comboKeycaps, getShortcutCombo, type ShortcutId } from '@/lib/desktop-shortcuts';
import { getDesktopConfig } from '@/lib/runtime-config';
import { useReferenceInfo } from '@/lib/use-reference-info';
import { cn } from '@/lib/utils';
import {
  activateTab,
  activeTab,
  allGroups,
  findGroup,
  focusGroup,
  isChatRef,
  isSideGroup,
  openInGroup,
  pinTab,
  resizeSplit,
  setMaximized,
  showsChat,
  sideGroups,
  sideVisible,
  type Group,
  type LayoutNode,
  type Split,
  type Tab,
  type TabRef,
} from '@/lib/workspace/layout';
import { firstPanes, nextPanes, paneState, type Panes } from '@/lib/workspace/panes';
import { requestOpenSession } from '@/lib/workspace/session-signals';
import { workspaceOfRow } from '@/lib/workspace/workspace-key';
import {
  BodyDropIndicator,
  TabDndProvider,
  useBodyDrop,
  useDropTarget,
  useStripDrop,
  useStripGap,
  useTabDrag,
} from './tab-dnd';
import { ChatTabMenu } from './chat-tab-menu';
import { ChatPlaceComposer, useNewChatTarget } from './new-chat';
import { NarrowOverlay } from './narrow-overlay';
import { ResizeHandle } from './resize-handle';
import { readPanes, slidePanes, type PaneSizes } from './slide-panes';
import { bodyKey, tabKind } from './tab-kinds';
import { useWorkspaceAgent } from './use-workspace-agent';
import { useWorkspaceSession } from './use-workspace-session';
import { useWorkspaceWidth } from './use-workspace-width';
import { BodyCoveredProvider, GroupIdProvider, useWorkspace } from './workspace-context';

/** Which outer edges of the workspace a node touches: the top-left strip
 *  holds the sidebar controls, the top-right one the side panel toggle and
 *  the room a frameless window's own buttons need. */
export interface Corner {
  top: boolean;
  left: boolean;
  right: boolean;
}

/** A chat never gets narrower than this; other groups than these. */
const CHAT_MIN_PX = 400;
const GROUP_MIN_PX = 220;
const GROUP_MIN_HEIGHT_PX = 120;

/** Holds a chat, or the place one goes. */
function containsChat(node: LayoutNode): boolean {
  return node.type === 'group' ? !isSideGroup(node) : node.children.some(containsChat);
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

const WINDOW_CORNER: Corner = { top: true, left: true, right: true };

const PanesContext = createContext<Panes | null>(null);

/** The workspace's groups and splits, as the layout says to draw them.
 *  `corner` is which of the window's edges they reach: all of them, unless
 *  something else (the new-session page's composer) sits on the left. */
export function LayoutView({ corner = WINDOW_CORNER }: { corner?: Corner }) {
  const width = useWorkspaceWidth();
  if (width !== 'wide') return <NarrowLayout phone={width === 'phone'} corner={corner} />;
  return <WideLayout corner={corner} />;
}

/** A lone group is drawn as a row of one, so a panel opening beside it adds to
 *  the row and leaves the group as it is: a chat keeps its scroll and its
 *  message box. */
function asSplit(root: LayoutNode): Split {
  return root.type === 'split' ? root : { type: 'split', id: 'row', direction: 'row', children: [root], sizes: [1] };
}

function WideLayout({ corner }: { corner: Corner }) {
  const { layout } = useWorkspace();
  const rootRef = useRef<HTMLDivElement>(null);
  const [seen, setPanes] = useState(() => firstPanes(layout));
  const panes = nextPanes(seen, layout);
  if (panes !== seen) setPanes(panes);
  const slide = (before: PaneSizes) => {
    if (!rootRef.current) return;
    void slidePanes(rootRef.current, before).then(() =>
      setPanes((now) => (now.slide === panes.slide && now.leaving.size > 0 ? { ...now, leaving: new Set() } : now)),
    );
  };
  return (
    <PanesContext.Provider value={panes}>
      <TabDndProvider>
        <BeforeChange of={panes.slide} read={() => readPanes(rootRef.current)} play={slide}>
          <div ref={rootRef} className="relative flex h-full min-h-0 w-full min-w-0">
            <SplitView split={asSplit(layout.root)} corner={corner} multi={panes.shown.size > 1} />
            {corner.top && corner.right && <WindowCorner />}
          </div>
        </BeforeChange>
      </TabDndProvider>
    </PanesContext.Provider>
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
  const panes = useContext(PanesContext);
  const containerRef = useRef<HTMLDivElement>(null);
  // Sizes while a divider is dragged; written to the layout on release.
  const [dragSizes, setDragSizes] = useState<number[] | null>(null);
  const sizes = dragSizes ?? split.sizes;
  const row = split.direction === 'row';
  const states = split.children.map((child) => (panes ? paneState(panes, child) : 'shown'));
  // With all of them leaving, they keep their shares.
  const settled = states.includes('shown') ? 'shown' : 'leaving';
  const laidOut = split.children.flatMap((_, i) => (states[i] === settled ? [i] : []));
  const share = laidOut.reduce((sum, i) => sum + (sizes[i] ?? 1), 0) || 1;

  const startDrag = (index: number, nextIndex: number, event: ReactPointerEvent) => {
    const el = containerRef.current;
    if (!el) return;
    event.preventDefault();
    const rect = el.getBoundingClientRect();
    // The room the sizes of all the children stand for, hidden ones included.
    const total = (row ? rect.width : rect.height) / share;
    if (total <= 0) return;
    const start = row ? event.clientX : event.clientY;
    const base = [...sizes];
    const pair = (base[index] ?? 0) + (base[nextIndex] ?? 0);
    const minA = minSize(split.children[index], row) / total;
    const minB = minSize(split.children[nextIndex], row) / total;
    let latest = base;
    const move = (e: PointerEvent) => {
      const delta = ((row ? e.clientX : e.clientY) - start) / total;
      const a = Math.max(minA, Math.min(pair - minB, (base[index] ?? 0) + delta));
      latest = [...base];
      latest[index] = a;
      latest[nextIndex] = pair - a;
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
      {split.children.map((child, i) => {
        if (states[i] === 'away') return null;
        const place = laidOut.indexOf(i);
        const previous = laidOut[place - 1];
        // On its way out it no longer counts in the row, and keeps the edges
        // of the window it had.
        const leaves = place < 0;
        const childAt = leaves ? { index: i, count: split.children.length } : { index: place, count: laidOut.length };
        const min = minSize(child, row);
        return (
          <Fragment key={child.id}>
            {previous !== undefined && <ResizeHandle row={row} onPointerDown={(e) => startDrag(previous, i, e)} />}
            <div
              data-pane={leaves ? 'leaving' : 'shown'}
              data-axis={split.direction === 'row' ? 'row' : 'col'}
              className={cn('relative flex min-h-0 min-w-0', leaves && 'shadow-[0_0_0_1px_hsl(var(--border))]')}
              style={
                leaves
                  ? { flex: '0 0 0px' }
                  : { flex: `${(sizes[i] ?? 1) / share} 1 0px`, ...(row ? { minWidth: min } : { minHeight: min }) }
              }
            >
              <div className="flex h-full min-h-0 w-full min-w-0">
                <NodeView
                  node={child}
                  corner={childCorner(corner, row, childAt.index, childAt.count)}
                  multi={multi}
                />
              </div>
            </div>
          </Fragment>
        );
      })}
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
  const chatActive = tab ? tab.ref.kind === 'new-chat' || showsChat(tab.ref) : !isSideGroup(group);
  const Body = tab ? tabKind(tab.ref).Body : null;
  const bodyDropRef = useBodyDrop(group.id);
  const dropZone = useDropTarget(group.id);
  const focus = () => {
    if (ws.layout.focusedGroupId !== group.id) ws.update((l) => focusGroup(l, group.id));
  };
  const bodyRef = useRef<HTMLDivElement>(null);
  useLayoutHold(bodyRef, chatActive ? 'center' : 'start');
  // From one tool to another; a chat fades itself in.
  useFadeOnChange(bodyRef, chatActive ? null : tab ? bodyKey(tab) : 'empty');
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
          <div ref={bodyRef} className="relative h-full w-full">
            {tab && Body ? <Body key={bodyKey(tab)} tab={tab} actionsContainer={actionsEl} /> : <EmptyGroup group={group} />}
          </div>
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
  const titleMode = phone || (entries.length === 1 && isChatRef(entries[0].tab.ref));
  const [tabsEl, setTabsEl] = useState<HTMLDivElement | null>(null);
  const overflowing = useOverflowing(tabsEl, folded !== undefined && !phone);
  const maximized = ws.layout.maximizedGroupId === group.id;
  const stripDropRef = useStripDrop(group.id);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const setStripEl = useCallback(
    (el: HTMLDivElement | null) => {
      stripRef.current = el;
      stripDropRef(el);
    },
    [stripDropRef],
  );
  // A folded strip stands for several groups; its drops keep no gap.
  const gap = useStripGap(group.id);
  const showGap = gap !== null && !folded;
  const topLeft = corner.top && corner.left;
  // Each tab's place among the strip's tabs other than the one dragged.
  let position = 0;
  const topRight = corner.top && corner.right;
  return (
    <FlipList listRef={stripRef} order={shown.map(({ tab }) => tab.id).join()}>
      {/* A strip along the window's top edge is the title bar on desktop: a drag
          region, with every control opting out. A strip lower down (the bottom
          half of a split) is not, or dragging its empty end would move the window. */}
      <div
        ref={setStripEl}
        data-strip-group={group.id}
        style={corner.top ? DRAG_REGION : undefined}
        className={cn(
          'flex h-12 flex-shrink-0 items-center gap-1 pr-2',
          chatActive ? 'pl-2 sm:pl-6' : 'border-b border-border pl-1.5',
          topLeft && !chatActive && 'pl-2',
        )}
      >
        {topLeft && <PageHeaderLead />}
        {/* Tabs narrow to share the strip, and scroll once they are as narrow
            as they go; "+" stays right after them, and what is left of the
            strip still drags the window. */}
        <div ref={setTabsEl} className={cn('flex min-w-0 items-center gap-0.5 overflow-x-auto', TAB_SCROLL_STYLE)}>
          {shown.map(({ tab, group: owner }) => {
            const dragged = gap?.draggingTabId === tab.id;
            const style = showGap && !dragged ? gap.before(position) : undefined;
            if (!dragged) position += 1;
            return (
              <TabButton
                key={tab.id}
                tab={tab}
                group={owner}
                titleMode={titleMode}
                active={owner.id === group.id && group.activeTabId === tab.id}
                gapStyle={style}
              />
            );
          })}
          {/* Cancels the strip's own spacing until it opens, so the "+" stays put. */}
          {showGap && <div aria-hidden className="-ml-0.5 shrink-0 self-stretch" style={gap.end(position)} />}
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
            <IconSwap
              active={maximized}
              from={<Maximize2 className="h-3.5 w-3.5" />}
              to={<Minimize2 className="h-3.5 w-3.5" />}
            />
          </StripButton>
        )}
        {folded ? (
          topRight && (
            <>
              <SidePanelToggle />
              <DesktopWindowControlsSpacer />
            </>
          )
        ) : (
          <CornerRoom open={topRight} />
        )}
      </div>
    </FlipList>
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
        'inline-flex h-8 w-8 flex-shrink-0 cursor-pointer items-center justify-center rounded transition-colors hover:bg-muted hover:text-foreground',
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
  gapStyle,
}: {
  tab: Tab;
  group: Group;
  titleMode: boolean;
  /** The tab in view; in a folded strip only the shown group's counts. */
  active?: boolean;
  /** While a tab is dragged: the gap this tab opens before itself. */
  gapStyle?: React.CSSProperties;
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
  const withMenu = (el: React.ReactElement) =>
    showsChat(tab.ref) ? (
      <ChatTabMenu instanceId={tab.ref.instanceId} onClose={() => ws.closeTab(tab.id)}>
        {el}
      </ChatTabMenu>
    ) : (
      el
    );
  if (titleMode) {
    return withMenu(
      <div
        ref={setRef}
        data-tab-id={tab.id}
        data-flip={tab.id}
        {...drag.listeners}
        style={{ ...NO_DRAG, ...gapStyle }}
        className={cn(
          'group/tab flex min-w-0 items-center gap-2 font-mono text-sm font-normal text-foreground',
          // Dragged, it leaves the strip; the ghost is what moves.
          drag.isDragging && 'hidden',
        )}
      >
        <Label tab={tab} titleMode />
        {/* Read as a header, closable like any tab: the × shows on hover. */}
        <CloseTabButton tab={tab} className="opacity-0 focus-visible:opacity-60 group-hover/tab:opacity-60" />
      </div>,
    );
  }
  const dirty = tab.ref.kind === 'file' && ws.dirtyPaths.has(tab.ref.path);
  return withMenu(
    <div
      ref={setRef}
      data-tab-id={tab.id}
      data-flip={tab.id}
      {...drag.listeners}
      style={{ ...NO_DRAG, ...gapStyle }}
      onMouseDown={(e) => {
        // Middle click closes, as in a browser.
        if (e.button === 1) {
          e.preventDefault();
          ws.closeTab(tab.id);
        }
      }}
      className={cn(
        'group/tab flex h-8 max-w-[15rem] items-center rounded-md font-mono text-xs transition-colors',
        // The others narrow first, then the tab being looked at, before any scrolls off.
        active
          ? 'min-w-28 shrink bg-foreground/[0.06] text-foreground'
          : 'min-w-[6.25rem] shrink-[1000] text-muted-foreground hover:text-foreground',
        drag.isDragging && 'hidden',
      )}
    >
      <button
        type="button"
        onClick={() => {
          ws.update((l) => activateTab(l, tab.id));
          if (tab.ref.kind === 'terminal') ws.focusTerminal(tab.ref.terminalId);
          if (tab.ref.kind === 'browser') focusPage(tab.ref.browserId);
        }}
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
    </div>,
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

/** Shows or puts away the side panel; drawn at the window's top right. */
export function SidePanelButton({ shown, onToggle }: { shown: boolean; onToggle: () => void }) {
  return (
    <StripButton label={shown ? 'Hide side panel' : 'Show side panel'} active={shown} onClick={onToggle}>
      <PanelRight className="h-3.5 w-3.5" />
    </StripButton>
  );
}

/** A chat-only workspace has a side panel only once a link opened one, unless it
 *  is an agent's. */
function useSideToggleOffered(): boolean {
  const ws = useWorkspace();
  const { agent } = useWorkspaceAgent();
  return ws.identity.hasFolder || agent !== null || sideGroups(ws.layout.root).length > 0;
}

function SidePanelToggle() {
  const ws = useWorkspace();
  const offered = useSideToggleOffered();
  return offered ? <SidePanelButton shown={ws.sideShown} onToggle={ws.toggleSide} /> : null;
}

/** What sits at the window's top right whichever group is under it. Drawn once
 *  over the strips, so the button stays under the pointer while the side panel
 *  it opens and shuts slides past. */
function WindowCorner() {
  return (
    <div className="pointer-events-none absolute right-[calc(0.5rem+var(--panel-cut,0px))] top-0 z-10 flex h-12 items-center gap-1 [&>button]:pointer-events-auto">
      <SidePanelToggle />
      <DesktopWindowControlsSpacer />
    </div>
  );
}

const STRIP_GAP_PX = 4;
const STRIP_BUTTON_PX = 32;

/** The room a strip leaves for `WindowCorner`. It opens and closes with the
 *  side panel, so the buttons before it don't jump. */
function CornerRoom({ open }: { open: boolean }) {
  const toggle = useSideToggleOffered();
  const controls = useDesktopWindowControls();
  const parts = [...(toggle ? [STRIP_BUTTON_PX] : []), ...(controls ? [WINDOW_CONTROLS_PX] : [])];
  const width = open ? parts.reduce((sum, part) => sum + part + STRIP_GAP_PX, -STRIP_GAP_PX) : -STRIP_GAP_PX;
  return (
    <div
      aria-hidden
      className={cn(
        'shrink-0 ease-slide transition-[width,margin]',
        open ? 'duration-(--motion-panel-out)' : 'duration-(--motion-panel-in)',
      )}
      // Closed, it also takes back the gap the strip puts before it.
      style={{ width: Math.max(0, width), marginLeft: Math.min(0, width) }}
    />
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
function NarrowLayout({ phone, corner }: { phone: boolean; corner: Corner }) {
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
  const overlayToggled = useChanged(overlay);
  return (
    <TabDndProvider>
      <BodyCoveredProvider value={overlay}>
        {base && (
          <GroupView group={base} corner={corner} multi={false} folded={{ groups: shownMain ? main : side, phone }} />
        )}
      </BodyCoveredProvider>
      {overlay && shownSide && (
        <NarrowOverlay arrives={overlayToggled} onClose={ws.toggleSide}>
          <GroupView
            group={shownSide}
            corner={{ top: true, left: false, right: true }}
            multi={false}
            folded={{ groups: side, phone }}
          />
        </NarrowOverlay>
      )}
    </TabDndProvider>
  );
}

// ── Opening things: the + menu and an empty group ───────────────────────────

/** A + menu row's shortcut, on desktop only (the web leaves these keys to
 *  the browser). */
function ShortcutKeys({ id }: { id: ShortcutId }) {
  if (getDesktopConfig() === null) return null;
  return <Kbd className="ml-auto" keys={comboKeycaps(getShortcutCombo(id))} />;
}

/** What a strip's "+" (or an empty side group's tiles) can open, each into
 *  that group itself. */
function useOpeners(group: Group) {
  const ws = useWorkspace();
  const session = useWorkspaceSession();
  const target = useNewChatTarget();
  const { agent } = useWorkspaceAgent();
  // What the + menu (or an empty side group's tiles) opens shows in this
  // group, the strip it was asked from.
  const open = (ref: TabRef) => ws.update((l) => openInGroup(l, ref, group.id));
  return {
    folder: ws.identity.hasFolder,
    canUseTerminal: ws.canUseTerminal,
    canUseBrowser: ws.canUseBrowser,
    linkedTaskId: session?.task_id ?? null,
    newChat: ws.chats && target ? () => ws.newChat(group.id, { here: true }) : null,
    openChanges: () => open({ kind: 'changes' }),
    openFiles: () => open({ kind: 'files' }),
    openTasks: () => open({ kind: 'tasks' }),
    openHistory: () => open({ kind: 'history' }),
    openAgent: agent ? () => open({ kind: 'agent', agentProfileId: agent.id }) : null,
    openTerminal: () => ws.newTerminal(group.id, { here: true }),
    openBrowser: () => ws.newBrowser(group.id, { here: true }),
    openTask: (taskId: string) => open({ kind: 'task', taskId }),
  };
}

const PLUS_BUTTON =
  'ml-0.5 inline-flex h-7 w-7 flex-shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground';

function PlusMenu({ group }: { group: Group }) {
  const ws = useWorkspace();
  const o = useOpeners(group);
  // Someone else's session: nothing of the owner's to open here.
  if (!ws.isOwner) return null;
  // An agent's chat has the middle to itself: what "+" adds goes beside it, and
  // the side panel's own "+" has the rest.
  if (isAgentWorkspace(ws.identity) && !isSideGroup(group)) {
    return (
      <button
        type="button"
        aria-label="New chat"
        title="New chat"
        data-flip="+"
        style={NO_DRAG}
        onClick={() => ws.newChat(group.id)}
        className={PLUS_BUTTON}
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Open a tab"
          title="Open a tab"
          data-flip="+"
          style={NO_DRAG}
          className={PLUS_BUTTON}
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-[13rem] font-mono">
        {/* The side panel's tiles, in the same order. */}
        {o.newChat && (
          <DropdownMenuItem className="cursor-pointer gap-2" onSelect={o.newChat}>
            <MessageCircle className="h-4 w-4 text-muted-foreground" />
            Chat
            <ShortcutKeys id="chat-new" />
          </DropdownMenuItem>
        )}
        {o.openAgent && (
          <DropdownMenuItem className="cursor-pointer gap-2" onSelect={o.openAgent}>
            <Bot className="h-4 w-4 text-muted-foreground" />
            Agent
          </DropdownMenuItem>
        )}
        {o.folder && (
          <DropdownMenuItem className="cursor-pointer gap-2" onSelect={o.openFiles}>
            <FilesIcon className="h-4 w-4 text-muted-foreground" />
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
        {o.canUseBrowser && (
          <DropdownMenuItem className="cursor-pointer gap-2" onSelect={o.openBrowser}>
            <Globe className="h-4 w-4 text-muted-foreground" />
            Browser
            <ShortcutKeys id="browser-new" />
          </DropdownMenuItem>
        )}
        <DropdownMenuItem className="cursor-pointer gap-2" onSelect={o.openTasks}>
          <ListTodo className="h-4 w-4 text-muted-foreground" />
          Tasks
          <ShortcutKeys id="open-tasks" />
        </DropdownMenuItem>
        <DropdownMenuItem className="cursor-pointer gap-2" onSelect={o.openHistory}>
          <Clock className="h-4 w-4 text-muted-foreground" />
          History
        </DropdownMenuItem>
        {o.folder && (
          <DropdownMenuItem className="cursor-pointer gap-2" onSelect={o.openChanges}>
            <FileDiff className="h-4 w-4 text-muted-foreground" />
            Changes
            <ShortcutKeys id="open-diff" />
          </DropdownMenuItem>
        )}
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

/** Shown where the workspace's chats were, once the last one closed. */
function ChatPlace({ group }: { group: Group }) {
  const { identity } = useWorkspace();
  return <ChatPlaceBody key={identity.key} group={group} />;
}

function ChatPlaceBody({ group }: { group: Group }) {
  const router = useRouter();
  const ws = useWorkspace();
  const o = useOpeners(group);
  const sessions = useWorkspaceSessions();
  // Stays once shown: a session started elsewhere in this folder must not take
  // the composer away from what is being written in it.
  const [composing, setComposing] = useState(sessions.length === 0);
  if (!composing && sessions.length === 0) setComposing(true);
  if (composing) return <ChatPlaceComposer focused={ws.layout.focusedGroupId === group.id} />;
  return (
    <div className="custom-scrollbar flex h-full justify-center overflow-y-auto px-4 py-10">
      <div className="w-full max-w-sm space-y-1">
        {o.newChat && ws.isOwner && (
          <button type="button" className={EMPTY_ROW} onClick={o.newChat}>
            <Plus className="h-4 w-4 text-muted-foreground" />
            New chat
          </button>
        )}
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
      </div>
    </div>
  );
}

/** The surface the side panel's tiles and its task row share: a soft card
 *  that firms up under the pointer. */
const OPEN_CARD =
  'cursor-pointer rounded-xl border border-border/50 bg-foreground/[0.03] text-left transition-colors hover:border-border hover:bg-foreground/[0.06] dark:bg-foreground/[0.04] dark:hover:bg-foreground/[0.08]';

/** One thing an empty side group can open: a card in a grid of them, its
 *  icon at the top and its name at the foot. No shortcut on it: the + menu
 *  carries those, and a tile stays just an icon and a name. */
function OpenTile({ icon, label, onClick }: { icon: React.ReactNode; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn('group/tile flex flex-col gap-3 px-5 py-4', OPEN_CARD)}
    >
      <span className="text-muted-foreground transition-colors group-hover/tile:text-foreground [&>svg]:size-4">
        {icon}
      </span>
      <span className="font-mono text-sm text-foreground">{label}</span>
    </button>
  );
}

/** The task this session works on, as a card under the tiles. */
function LinkedTaskRow({ taskId, onOpen }: { taskId: string; onOpen: () => void }) {
  const { info } = useReferenceInfo('task', taskId);
  return (
    <button
      type="button"
      className={cn('flex w-full items-center gap-3 px-4 py-3 font-mono text-sm text-foreground', OPEN_CARD)}
      onClick={onOpen}
    >
      <ListTodo className="h-4 w-4 shrink-0 text-muted-foreground" />
      {info?.identifier && <span className="shrink-0 text-xs text-muted-foreground">{info.identifier}</span>}
      <span className="truncate">{info?.title ?? 'Task'}</span>
    </button>
  );
}

/** A tile's widest, and the space between two. */
const TILE_REM = 8.5;
const TILE_GAP_REM = 1;

/** How many tiles a row of the empty side panel holds, at most: rows as
 *  even as they go (four as two and two, five as three and two, seven as
 *  four and three). */
function tileColumns(count: number): number {
  if (count === 4) return 2;
  return count > 6 ? 4 : Math.min(Math.max(count, 1), 3);
}

function EmptySideGroup({ group }: { group: Group }) {
  const ws = useWorkspace();
  const o = useOpeners(group);
  if (!ws.isOwner) return null;
  const tiles = [
    o.newChat && <OpenTile key="chat" icon={<MessageCircle />} label="Chat" onClick={o.newChat} />,
    o.openAgent && <OpenTile key="agent" icon={<Bot />} label="Agent" onClick={o.openAgent} />,
    o.folder && <OpenTile key="files" icon={<FilesIcon />} label="Files" onClick={o.openFiles} />,
    o.canUseTerminal && <OpenTile key="terminal" icon={<TerminalIcon />} label="Terminal" onClick={o.openTerminal} />,
    o.canUseBrowser && <OpenTile key="browser" icon={<Globe />} label="Browser" onClick={o.openBrowser} />,
    <OpenTile key="tasks" icon={<ListTodo />} label="Tasks" onClick={o.openTasks} />,
    <OpenTile key="history" icon={<Clock />} label="History" onClick={o.openHistory} />,
    o.folder && <OpenTile key="changes" icon={<FileDiff />} label="Changes" onClick={o.openChanges} />,
  ].filter((tile): tile is React.JSX.Element => Boolean(tile));
  const columns = tileColumns(tiles.length);
  return (
    <div className="custom-scrollbar flex h-full justify-center overflow-y-auto px-6 py-12">
      {/* No wider than that many tiles at their widest, so the rows come out
          even (a narrow panel takes fewer) and the task card below lines up
          with them. */}
      <div className="w-full" style={{ maxWidth: `${columns * TILE_REM + (columns - 1) * TILE_GAP_REM}rem` }}>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-4">{tiles}</div>
        {o.linkedTaskId && (
          <>
            <p className="pb-2 pt-8 text-[0.8rem] font-normal text-muted-foreground">This session&apos;s task</p>
            <LinkedTaskRow taskId={o.linkedTaskId} onOpen={() => o.openTask(o.linkedTaskId ?? '')} />
          </>
        )}
      </div>
    </div>
  );
}
