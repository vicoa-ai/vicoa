'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { clearWorkspaceLayout, loadPanelSessionView } from '@/components/files-git-panel/panel-storage';
import { SlidePanel } from '@/components/ui/slide-panel';
import { getPref, setPref } from '@/lib/desktop-prefs';
import { useChanged } from '@/lib/hooks/use-changed';
import {
  DEFAULT_SIDE_SIZE,
  activeTab,
  carrySidePanel,
  defaultLayout,
  findGroup,
  openTab,
  pruneTabs,
  type TabRef,
  type WorkspaceLayout,
} from '@/lib/workspace/layout';
import { emptyPanel, fixPanel, panelLayoutKey } from '@/lib/workspace/new-session-panel';
import { loadLayout, saveLayout, tabCount } from '@/lib/workspace/persist';
import { workspaceFor, type WorkspaceIdentity } from '@/lib/workspace/workspace-key';
import { LayoutView, type Corner } from './layout-view';
import { NarrowOverlay } from './narrow-overlay';
import { ResizeHandle } from './resize-handle';
import { useWorkspaceApi } from './use-workspace-api';
import { useWorkspaceWidth } from './use-workspace-width';
import { WorkspaceProvider } from './workspace-context';

/** Whether the new-session page's panel is left open: one choice, whatever the
 *  folder. */
const OPEN_PREF = 'newSession:panelOpen';
/** The id the composer goes by while it is in use, in place of a group's:
 *  the panel's own keys (⌘W, Ctrl+Tab) leave its tabs alone meanwhile. */
const COMPOSER = 'composer';
/** What the new-session page goes by. Its old panel had keys under this too, read
 *  once for whether it was open. */
const NEW_SESSION = 'new-session';
/** The panel is drawn right of the composer, reaching the window's top and
 *  right edges. */
const PANEL_CORNER: Corner = { top: true, left: false, right: true };
/** As narrow as each side goes when the divider is dragged. */
const COMPOSER_MIN_PX = 400;
const PANEL_MIN_PX = 220;

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null; // Storage blocked: the panel just isn't remembered.
  }
}

function loadOpen(store: Storage | null): boolean {
  const open = getPref<boolean>(OPEN_PREF);
  if (typeof open === 'boolean') return open;
  return store ? loadPanelSessionView(store, NEW_SESSION).open : false;
}

function loadPanel(key: string, agentProfileId: string | null): WorkspaceLayout {
  const store = storage();
  const saved = store ? loadLayout(store, panelLayoutKey(key)) : null;
  if (agentProfileId === null) return fixPanel({ ...(saved ?? emptyPanel(true)), sideHidden: !loadOpen(store) });
  const first = () => openTab(emptyPanel(true), { kind: 'agent', agentProfileId });
  return fixPanel(saved ?? { ...first(), sideHidden: true });
}

/** Where the page's composer will start a session; nulls while it isn't known. */
export interface PanelFolder {
  machineId: string | null;
  /** As picked (`~` allowed). */
  cwd: string | null;
  homeDir: string | null;
}

export interface PagePanelState {
  /** What the page goes by where a session's id is asked for. */
  pageId: string;
  agentProfileId: string | null;
  /** Loaded from this device (after the page is live): from then on it can
   *  be drawn. */
  ready: boolean;
  identity: WorkspaceIdentity;
  /** As the tabs see it: focused on the composer while that is in use. */
  layout: WorkspaceLayout;
  update: (change: (layout: WorkspaceLayout) => WorkspaceLayout) => void;
  shown: boolean;
  toggle: () => void;
  /** There is a folder to show, or something open: the page offers the panel. */
  offered: boolean;
  /** The composer, or the panel, is what the user works in now. */
  focusComposer: () => void;
  focusPanel: () => void;
  /** The panel's session, not the page's composer, takes the window's
   *  shortcuts, pastes and quotes. */
  sessionInUse: boolean;
  /** A session started in `startedIn`: what the panel shows goes along into
   *  that session's workspace. Terminals and browser tabs move, shells and
   *  pages as they are; a terminal only into the panel's own folder, since a
   *  new worktree is elsewhere. */
  carryTo: (instanceId: string, startedIn: { machineId: string; cwd: string; homeDir: string | null }) => void;
}

const NO_FOLDER: PanelFolder = { machineId: null, cwd: null, homeDir: null };

/**
 * The new-session page's side panel: the workspace's side panel for the
 * folder the composer is pointed at, with tabs of its own. Each folder keeps
 * what was open in it (apart from that folder's workspace); open or put away
 * is one choice for the page. `enabled` is false where the composer is a tab
 * in a workspace, which has a side panel already.
 */
export function useNewSessionPanel(folder: PanelFolder, enabled: boolean): PagePanelState {
  return usePagePanel(NEW_SESSION, folder, enabled, null);
}

/** The side panel of an agent's page before its first message, which begins on
 *  the agent itself. Its folder is only made when the chat starts. */
export function useAgentPagePanel(agentProfileId: string): PagePanelState {
  return usePagePanel(`agent:${agentProfileId}`, NO_FOLDER, true, agentProfileId);
}

function usePagePanel(
  pageId: string,
  folder: PanelFolder,
  enabled: boolean,
  agentProfileId: string | null,
): PagePanelState {
  const identity = useMemo(
    () =>
      workspaceFor({
        instanceId: pageId,
        machineId: folder.machineId,
        cwd: folder.cwd,
        homeDir: folder.homeDir,
        isOwner: true,
      }),
    [pageId, folder.machineId, folder.cwd, folder.homeDir],
  );
  // The layout is this device's, so it is read once the page is live: the
  // server, and the browser's first pass over its HTML, see it put away.
  const [live, setLive] = useState(false);
  useEffect(() => setLive(true), []);
  const key = enabled && live ? identity.key : null;
  const [state, setState] = useState<{ key: string | null; layout: WorkspaceLayout }>(() => ({
    key: null,
    layout: emptyPanel(true),
  }));
  // Adjusted during render, so another folder never paints a frame of the
  // last one's tabs.
  let current = state;
  if (state.key !== key) {
    current = { key, layout: key === null ? state.layout : loadPanel(key, agentProfileId) };
    setState(current);
  }
  const stateRef = useRef(current);
  stateRef.current = current;

  useEffect(() => {
    if (current.key === null) return;
    const store = storage();
    if (store) saveLayout(store, panelLayoutKey(current.key), current.layout);
  }, [current.key, current.layout]);
  const hidden = current.layout.sideHidden;
  const savedOpenRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (agentProfileId !== null || current.key === null || savedOpenRef.current === !hidden) return;
    if (savedOpenRef.current === null) {
      // From here on the choice is this pref; the old panel's keys go.
      const store = storage();
      try {
        if (store) clearWorkspaceLayout(store, NEW_SESSION);
      } catch {
        // Blocked: the old keys stay, and are never read again.
      }
    }
    savedOpenRef.current = !hidden;
    setPref(OPEN_PREF, !hidden);
  }, [agentProfileId, current.key, hidden]);

  const update = useCallback((change: (layout: WorkspaceLayout) => WorkspaceLayout) => {
    setState((prev) => {
      const next = change(prev.layout);
      return next === prev.layout ? prev : { ...prev, layout: fixPanel(next) };
    });
  }, []);
  const toggle = useCallback(() => update((l) => ({ ...l, sideHidden: !l.sideHidden })), [update]);

  const [composerFocused, setComposerFocused] = useState(true);
  const focusComposer = useCallback(() => setComposerFocused(true), []);
  const focusPanel = useCallback(() => setComposerFocused(false), []);
  const layout = useMemo(
    () => (composerFocused ? { ...current.layout, focusedGroupId: COMPOSER } : current.layout),
    [composerFocused, current.layout],
  );

  const groupInUse = findGroup(layout.root, layout.focusedGroupId);
  const kindInUse = groupInUse ? activeTab(groupInUse)?.ref.kind : undefined;

  const homeDir = identity.homeDir;
  const carryTo = useCallback<PagePanelState['carryTo']>(
    (instanceId, startedIn) => {
      const { key: panelKey, layout: panel } = stateRef.current;
      const store = storage();
      if (!store || panelKey === null || panel.sideHidden || tabCount(panel) === 0) return;
      const target = workspaceFor({
        instanceId,
        machineId: startedIn.machineId,
        cwd: startedIn.cwd,
        homeDir: startedIn.homeDir ?? homeDir,
        isOwner: true,
      });
      if (!target.hasFolder) return;
      const sameFolder = target.key === panelKey;
      const into = loadLayout(store, target.key) ?? defaultLayout(instanceId);
      saveLayout(store, target.key, carrySidePanel(into, panel, (ref) => ref.kind !== 'terminal' || sameFolder));
      const moved = (ref: TabRef) => ref.kind === 'browser' || (ref.kind === 'terminal' && sameFolder);
      const rest = fixPanel(pruneTabs(panel, (ref) => !moved(ref)));
      if (tabCount(rest) === tabCount(panel)) return;
      saveLayout(store, panelLayoutKey(panelKey), rest);
      setState((prev) => (prev.key === panelKey ? { ...prev, layout: rest } : prev));
    },
    [homeDir],
  );

  return {
    pageId,
    agentProfileId,
    ready: current.key !== null,
    identity,
    layout,
    update,
    shown: current.key !== null && !hidden,
    toggle,
    offered: agentProfileId !== null || identity.hasFolder || tabCount(current.layout) > 0,
    focusComposer,
    focusPanel,
    sessionInUse: !hidden && (kindInUse === 'session' || kindInUse === 'local-session'),
    carryTo,
  };
}

/**
 * The panel itself, right of the page's composer: the workspace's side
 * panel (tabs, groups, the + menu, the tiles of an empty one) for the
 * composer's folder. Laid over the page from the right on a narrow window.
 * Its tasks are the folder's project's.
 */
export function PagePanel({
  panel,
  projectId,
  machineOnline,
  startTaskSession,
}: {
  panel: PagePanelState;
  projectId: string | null;
  machineOnline: boolean;
  /** "Start session" on a task. */
  startTaskSession: (taskId: string, subtaskIds: string[]) => void;
}) {
  const { api, dialogs } = useWorkspaceApi({
    identity: panel.identity,
    key: panel.identity.key,
    instanceId: panel.pageId,
    agentProfileId: panel.agentProfileId,
    isOwner: true,
    chats: false,
    projectId,
    layout: panel.layout,
    update: panel.update,
    sideShown: panel.shown,
    toggleSide: panel.toggle,
    startTaskSession,
    machineOnline,
  });
  const width = useWorkspaceWidth();
  const toggled = useChanged(panel.shown);
  return (
    <WorkspaceProvider value={api}>
      {width === 'wide' ? <WidePanel panel={panel} /> : panel.shown && <OverlayPanel panel={panel} arrives={toggled} />}
      {dialogs}
    </WorkspaceProvider>
  );
}

/** Beside the composer, a divider between them. */
function WidePanel({ panel }: { panel: PagePanelState }) {
  const [dragSize, setDragSize] = useState<number | null>(null);
  const size = dragSize ?? panel.layout.sideSize ?? DEFAULT_SIDE_SIZE;
  const { update } = panel;
  const startDrag = (event: ReactPointerEvent) => {
    const row = event.currentTarget.parentElement;
    if (!row) return;
    event.preventDefault();
    const rect = row.getBoundingClientRect();
    if (rect.width <= 0) return;
    const min = PANEL_MIN_PX / rect.width;
    const max = Math.max(min, 1 - COMPOSER_MIN_PX / rect.width);
    let latest = size;
    const move = (e: PointerEvent) => {
      latest = Math.min(max, Math.max(min, (rect.right - e.clientX) / rect.width));
      setDragSize(latest);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setDragSize(null);
      update((l) => ({ ...l, sideSize: latest }));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <>
      {panel.shown && <ResizeHandle row onPointerDown={startDrag} />}
      <SlidePanel
        open={panel.shown}
        className="relative"
        style={{ flex: `0 0 ${size * 100}%`, minWidth: PANEL_MIN_PX, maxWidth: `calc(100% - ${COMPOSER_MIN_PX}px)` }}
        onPointerDownCapture={panel.focusPanel}
        onFocusCapture={panel.focusPanel}
      >
        <LayoutView corner={PANEL_CORNER} />
      </SlidePanel>
    </>
  );
}

function OverlayPanel({ panel, arrives }: { panel: PagePanelState; arrives: boolean }) {
  return (
    <NarrowOverlay
      arrives={arrives}
      onClose={panel.toggle}
      onPointerDownCapture={panel.focusPanel}
      onFocusCapture={panel.focusPanel}
    >
      <LayoutView corner={PANEL_CORNER} />
    </NarrowOverlay>
  );
}
