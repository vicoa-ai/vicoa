'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useRouter } from 'next/navigation';
import { clearWorkspaceLayout, loadPanelSessionView } from '@/components/files-git-panel/panel-storage';
import { PANEL_BG } from '@/components/files-git-panel/styles';
import { NO_DRAG } from '@/lib/app-region';
import { getPref, setPref } from '@/lib/desktop-prefs';
import {
  DEFAULT_SIDE_SIZE,
  carrySidePanel,
  defaultLayout,
  pruneTabs,
  type WorkspaceLayout,
} from '@/lib/workspace/layout';
import { emptyPanel, fixPanel, panelLayoutKey } from '@/lib/workspace/new-session-panel';
import { loadLayout, saveLayout, tabCount } from '@/lib/workspace/persist';
import { workspaceFor, type WorkspaceIdentity } from '@/lib/workspace/workspace-key';
import { LayoutView, type Corner } from './layout-view';
import { ResizeHandle } from './resize-handle';
import { useWorkspaceApi } from './use-workspace-api';
import { useWorkspaceWidth } from './use-workspace-width';
import { WorkspaceProvider } from './workspace-context';

/** Whether the page's panel is left open: one choice, whatever the folder. */
const OPEN_PREF = 'newSession:panelOpen';
/** The id the composer goes by while it is in use, in place of a group's:
 *  the panel's own keys (⌘W, Ctrl+Tab) leave its tabs alone meanwhile. */
const COMPOSER = 'composer';
/** The old panel's keys for this page, read once for whether it was open. */
const OLD_PANEL_ID = 'new-session';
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
  return store ? loadPanelSessionView(store, OLD_PANEL_ID).open : false;
}

function loadPanel(key: string): WorkspaceLayout {
  const store = storage();
  const saved = store ? loadLayout(store, panelLayoutKey(key)) : null;
  return fixPanel({ ...(saved ?? emptyPanel(true)), sideHidden: !loadOpen(store) });
}

/** Where the page's composer will start a session. */
export interface PanelFolder {
  machineId: string | null;
  /** As picked (`~` allowed). */
  cwd: string | null;
  homeDir: string | null;
}

export interface NewSessionPanelState {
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
  /** A session started in `startedIn`: what the panel shows goes along into
   *  that session's workspace. Terminals move (their shells keep running);
   *  only into the panel's own folder, since a new worktree is elsewhere. */
  carryTo: (instanceId: string, startedIn: { machineId: string; cwd: string; homeDir: string | null }) => void;
}

/**
 * The new-session page's side panel: the workspace's side panel for the
 * folder the composer is pointed at, with tabs of its own. Each folder keeps
 * what was open in it (apart from that folder's workspace); open or put away
 * is one choice for the page. `enabled` is false where the composer is a tab
 * in a workspace, which has a side panel already.
 */
export function useNewSessionPanel(folder: PanelFolder, enabled: boolean): NewSessionPanelState {
  const identity = useMemo(
    () =>
      workspaceFor({
        instanceId: OLD_PANEL_ID,
        machineId: folder.machineId,
        cwd: folder.cwd,
        homeDir: folder.homeDir,
        isOwner: true,
      }),
    [folder.machineId, folder.cwd, folder.homeDir],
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
    current = { key, layout: key === null ? state.layout : loadPanel(key) };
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
    if (current.key === null || savedOpenRef.current === !hidden) return;
    if (savedOpenRef.current === null) {
      // From here on the choice is this pref; the old panel's keys go.
      const store = storage();
      try {
        if (store) clearWorkspaceLayout(store, OLD_PANEL_ID);
      } catch {
        // Blocked: the old keys stay, and are never read again.
      }
    }
    savedOpenRef.current = !hidden;
    setPref(OPEN_PREF, !hidden);
  }, [current.key, hidden]);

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

  const homeDir = identity.homeDir;
  const carryTo = useCallback<NewSessionPanelState['carryTo']>(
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
      if (!sameFolder) return;
      // The terminals went with their tabs; the rest stays open here too.
      const rest = fixPanel(pruneTabs(panel, (ref) => ref.kind !== 'terminal'));
      if (tabCount(rest) === tabCount(panel)) return;
      saveLayout(store, panelLayoutKey(panelKey), rest);
      setState((prev) => (prev.key === panelKey ? { ...prev, layout: rest } : prev));
    },
    [homeDir],
  );

  return {
    ready: current.key !== null,
    identity,
    layout,
    update,
    shown: current.key !== null && !hidden,
    toggle,
    offered: identity.hasFolder || tabCount(current.layout) > 0,
    focusComposer,
    focusPanel,
    carryTo,
  };
}

/**
 * The panel itself, right of the page's composer: the workspace's side
 * panel (tabs, groups, the + menu, the tiles of an empty one) for the
 * composer's folder. Laid over the page from the right on a narrow window.
 * Its tasks are the folder's project's, and "Start session" on one picks it
 * in the composer.
 */
export function NewSessionPanel({
  panel,
  projectId,
  machineOnline,
}: {
  panel: NewSessionPanelState;
  projectId: string | null;
  machineOnline: boolean;
}) {
  const router = useRouter();
  const startTaskSession = useCallback(
    (taskId: string, subtaskIds: string[]) => {
      const params = new URLSearchParams(window.location.search);
      params.set('taskId', taskId);
      if (subtaskIds.length > 0) params.set('subtasks', subtaskIds.join(','));
      else params.delete('subtasks');
      router.replace(`/dashboard/sessions/new?${params.toString()}`, { scroll: false });
    },
    [router],
  );
  const { api, dialogs } = useWorkspaceApi({
    identity: panel.identity,
    key: panel.identity.key,
    instanceId: OLD_PANEL_ID,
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
  return (
    <WorkspaceProvider value={api}>
      {panel.shown && (width === 'wide' ? <WidePanel panel={panel} /> : <OverlayPanel panel={panel} />)}
      {dialogs}
    </WorkspaceProvider>
  );
}

/** Beside the composer, a divider between them. */
function WidePanel({ panel }: { panel: NewSessionPanelState }) {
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
      <ResizeHandle row onPointerDown={startDrag} />
      <div
        className="relative flex min-h-0 min-w-0"
        style={{ flex: `0 0 ${size * 100}%`, minWidth: PANEL_MIN_PX, maxWidth: `calc(100% - ${COMPOSER_MIN_PX}px)` }}
        onPointerDownCapture={panel.focusPanel}
        onFocusCapture={panel.focusPanel}
      >
        <LayoutView corner={PANEL_CORNER} />
      </div>
    </>
  );
}

/** Over the page from the right; a click beside it puts it away. Below
 *  dialogs and menus; the terminal layer (z-45) draws a terminal over its box
 *  in here. No-drag over the whole window, so the page's title bar beside the
 *  panel closes it instead of moving the window (see the workspace's own
 *  overlay in layout-view). */
function OverlayPanel({ panel }: { panel: NewSessionPanelState }) {
  return (
    <div className="fixed inset-0 z-40" style={NO_DRAG}>
      <div aria-hidden className="absolute inset-0 bg-black/30" onClick={panel.toggle} />
      <div
        className="absolute inset-y-0 right-0 flex w-full max-w-[36rem] shadow-xl"
        style={{ backgroundColor: PANEL_BG }}
        onPointerDownCapture={panel.focusPanel}
        onFocusCapture={panel.focusPanel}
      >
        <LayoutView corner={PANEL_CORNER} />
      </div>
    </div>
  );
}
