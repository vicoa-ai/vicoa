'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { getPtyRpc } from '@/lib/pty-rpc';
import { onLayoutFrame } from '@/lib/layout-motion';
import { RpcError } from '@/lib/ws-client';
import { TerminalPane, createRpcPtyTransport } from '@/components/terminal-pane';
import {
  clearWorkspaceLayout,
  listSavedTerminalKeys,
  loadTerminals,
  saveTerminals,
  type PersistedTerminal,
  type SavedTerminals,
} from '@/components/files-git-panel/panel-storage';
import { workspaceIsIn, workspaceOfTerminals, type MachineFolder } from '@/lib/workspace/workspace-key';

/**
 * Keep-alive terminal sessions (desktop only).
 *
 * Terminal panes used to live inside the old files panel, so switching sessions
 * unmounted them and killed their ptys. This provider owns every terminal for
 * the lifetime of the app instead: panes are mounted in a layer that never
 * unmounts (until the tab is closed), and the visible pane is geometry-synced
 * over the panel's body area (the "viewport" the panel registers). Hidden
 * panes are display:none — xterm keeps its buffer, and TerminalPane's own
 * ResizeObserver re-fits on reveal.
 *
 * A workspace shows several terminals at once, one per visible terminal tab:
 * each tab registers a viewport of its own for its terminal
 * (`attachTerminalViewport`), and the pane lays itself over that. The session
 * page's panel registers one viewport for whichever terminal is active.
 *
 * Geometry overlay instead of a React portal on purpose: changing a portal's
 * container remounts its children, which would kill the pty on every session
 * switch — the exact bug this exists to fix.
 *
 * Persistence: tabs are written to localStorage. Their ptys run in the daemon's
 * pty host, so on load those still running are reattached and the rest (ended
 * by a quit, say) are dropped. Only keys restored (`restoreTerminals`) or
 * mutated (`addTerminal`) this app-run are written, so a saved layout is never
 * clobbered by the empty initial map.
 */

export interface TerminalTabInfo {
  id: string;
  machineId: string;
  cwd: string;
  /** One-shot input written to the shell once it's live (worktree setup: e.g.
   *  `npm ci && npm run build\r`). Transient — deliberately excluded from
   *  `toSavedTerminals`, so it never persists or re-runs on a restore. */
  initialInput?: string;
  /** The running pty, when the daemon can reattach it after a reload. */
  ptyId?: string;
}

export interface SessionTerminals {
  terminals: TerminalTabInfo[];
  /** The terminal tab the session last had selected (null = a fixed tab). */
  activeId: string | null;
}

export const EMPTY_SESSION_TERMINALS: SessionTerminals = { terminals: [], activeId: null };

/** Project the live session state down to the persisted shape. */
function toSavedTerminals(session: SessionTerminals | undefined): SavedTerminals {
  if (!session || session.terminals.length === 0) {
    return { terminals: [], activeIndex: -1 };
  }
  const activeIndex = session.activeId
    ? session.terminals.findIndex((t) => t.id === session.activeId)
    : -1;
  return {
    terminals: session.terminals.map((t) => {
      const saved: PersistedTerminal = { cwd: t.cwd, machineId: t.machineId, id: t.id };
      if (t.ptyId) saved.ptyId = t.ptyId;
      return saved;
    }),
    activeIndex,
  };
}

type Reattachable = PersistedTerminal & { id: string; ptyId: string };

function reattachable(saved: SavedTerminals): Reattachable[] {
  return saved.terminals.filter((t): t is Reattachable => Boolean(t.id && t.ptyId));
}

function keysToRestore(): string[] {
  if (typeof window === 'undefined') return [];
  return listSavedTerminalKeys(window.localStorage).filter(
    (key) => reattachable(loadTerminals(window.localStorage, key)).length > 0,
  );
}

// The daemon may still be starting when the app opens (after an update, say),
// so a socket that isn't up yet is retried before giving the tabs up.
const LIST_ATTEMPTS = 4;
const LIST_RETRY_MS = 2_000;

/** The ids of the ptys `machineId` runs; empty if it can't say. */
async function listLivePtys(machineId: string): Promise<Set<string>> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const result = await getPtyRpc(machineId).callRpc('pty-list', {});
      const ptys = (result as { ptys?: unknown } | null)?.ptys;
      const ids = new Set<string>();
      if (Array.isArray(ptys)) {
        for (const pty of ptys) {
          const id = (pty as { pty_id?: unknown } | null)?.pty_id;
          if (typeof id === 'string') ids.add(id);
        }
      }
      return ids;
    } catch (err) {
      const transient =
        err instanceof RpcError && (err.code === 'not_connected' || err.code === 'timeout');
      if (!transient || attempt >= LIST_ATTEMPTS) return new Set();
      await new Promise((resolve) => setTimeout(resolve, LIST_RETRY_MS));
    }
  }
}

interface Viewport {
  instanceId: string;
  el: HTMLElement;
}

interface TerminalSessionsApi {
  sessions: Record<string, SessionTerminals>;
  /** Create a terminal tab for a session and make it active. Returns the new
      tab's id so callers can focus exactly that pane (see focusTerminal).
      `initialInput` is written to the shell once it's live (worktree setup). */
  addTerminal: (
    instanceId: string,
    machineId: string,
    cwd: string,
    initialInput?: string,
  ) => string;
  /** Close a tab: its pane unmounts and the pty is killed. */
  closeTerminal: (instanceId: string, terminalId: string) => void;
  setActiveTerminal: (instanceId: string, terminalId: string | null) => void;
  /** Bring back a key's saved tabs whose ptys still run, with their saved ids;
      resolves to those ids. The first call for a key this app-run restores it;
      later calls resolve to the same ids (while in flight) or none. */
  restoreTerminals: (instanceId: string) => Promise<string[]>;
  /** Keys whose saved tabs are being restored. */
  restoring: ReadonlySet<string>;
  /** Tear a session down entirely (archived/deleted): every pane unmounts (so
      each pty is killed) and the session's persisted layout is dropped. */
  closeSession: (instanceId: string) => void;
  closeTerminalsIn: (folder: MachineFolder) => void;
  /** Register (el) / unregister (null) the panel-body area that should show
      the session's active terminal. */
  attachViewport: (instanceId: string, el: HTMLElement | null) => void;
  /** Register (el) / unregister (null) the area that shows one terminal,
      whether or not it is the active one (a workspace's terminal tab). */
  attachTerminalViewport: (instanceId: string, terminalId: string, el: HTMLElement | null) => void;
  /** Re-read where the viewports are: their boxes can move without resizing
      (a neighbouring group closed, a tab dragged), which nothing observes. */
  remeasure: () => void;
  /** Focus a session's terminal, retrying briefly while a freshly revealed
      pane's xterm (loaded async) mounts and becomes visible. Pass the target
      `terminalId` when switching tabs — the just-queued active-tab change isn't
      in state yet, so falling back to the stored activeId would focus the tab
      you're leaving. Omit it to focus whatever is active. */
  focusTerminal: (instanceId: string, terminalId?: string) => void;
}

const TerminalSessionsContext = createContext<TerminalSessionsApi | null>(null);

export function useTerminalSessions(): TerminalSessionsApi {
  const api = useContext(TerminalSessionsContext);
  if (api === null) {
    throw new Error('useTerminalSessions must be used within TerminalSessionsProvider');
  }
  return api;
}

export function TerminalSessionsProvider({ children }: { children: React.ReactNode }) {
  const [sessions, setSessions] = useState<Record<string, SessionTerminals>>({});
  const [viewport, setViewport] = useState<Viewport | null>(null);
  // Per-terminal viewports, keyed `${instanceId}:${terminalId}`.
  const [terminalViewports, setTerminalViewports] = useState<ReadonlyMap<string, HTMLElement>>(() => new Map());
  const [measureTick, setMeasureTick] = useState(0);
  const [restoring, setRestoring] = useState<ReadonlySet<string>>(() => new Set(keysToRestore()));
  const restoresRef = useRef(new Map<string, Promise<string[]>>());
  const counterRef = useRef(0);
  // Live lookups for focusTerminal (which runs on retry timers, so it must
  // read current state, not a stale closure).
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const paneElsRef = useRef(new Map<string, HTMLElement>());
  // Sessions restored or mutated this app-run. Only these are persisted, so an
  // untouched session's saved layout survives until it is reopened (otherwise
  // the empty initial `sessions` map would overwrite it on first render).
  const hydratedRef = useRef<Set<string>>(new Set());

  // Write-through persistence: whenever the map changes, re-serialize every
  // hydrated session. Cheap (a handful of sessions, a handful of tabs each) and
  // it keeps localStorage in lockstep with add/close/reorder/active changes.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    for (const instanceId of hydratedRef.current) {
      const session = sessions[instanceId];
      saveTerminals(window.localStorage, instanceId, toSavedTerminals(session));
    }
  }, [sessions]);

  const addTerminal = useCallback(
    (instanceId: string, machineId: string, cwd: string, initialInput?: string) => {
      counterRef.current += 1;
      // Renderer state only — Math.random is fine here.
      const id = `term-${counterRef.current}-${Math.random().toString(36).slice(2, 8)}`;
      hydratedRef.current.add(instanceId);
      setSessions((prev) => {
        const current = prev[instanceId] ?? EMPTY_SESSION_TERMINALS;
        const tab: TerminalTabInfo = { id, machineId, cwd };
        if (initialInput) tab.initialInput = initialInput;
        return {
          ...prev,
          [instanceId]: {
            terminals: [...current.terminals, tab],
            activeId: id,
          },
        };
      });
      return id;
    },
    [],
  );

  const restoreTerminals = useCallback((instanceId: string): Promise<string[]> => {
    const inFlight = restoresRef.current.get(instanceId);
    if (inFlight) return inFlight;
    if (hydratedRef.current.has(instanceId) || typeof window === 'undefined') {
      return Promise.resolve([]);
    }
    const saved = loadTerminals(window.localStorage, instanceId);
    const candidates = reattachable(saved);
    const done = (): void => {
      restoresRef.current.delete(instanceId);
      setRestoring((prev) => {
        if (!prev.has(instanceId)) return prev;
        const next = new Set(prev);
        next.delete(instanceId);
        return next;
      });
    };
    const restore = (async (): Promise<string[]> => {
      const machines = [...new Set(candidates.map((t) => t.machineId))];
      const live = new Map(
        await Promise.all(machines.map(async (m) => [m, await listLivePtys(m)] as const)),
      );
      const terminals: TerminalTabInfo[] = candidates
        .filter((t) => live.get(t.machineId)?.has(t.ptyId))
        .map((t) => ({ id: t.id, machineId: t.machineId, cwd: t.cwd, ptyId: t.ptyId }));
      const savedActiveId = saved.terminals[saved.activeIndex]?.id;
      const activeId = terminals.some((t) => t.id === savedActiveId) ? (savedActiveId ?? null) : null;
      // From here the key is written through, which also drops the tabs that
      // didn't come back from storage.
      hydratedRef.current.add(instanceId);
      setSessions((prev) => {
        const current = prev[instanceId] ?? EMPTY_SESSION_TERMINALS;
        const known = new Set(current.terminals.map((t) => t.id));
        return {
          ...prev,
          [instanceId]: {
            terminals: [...terminals.filter((t) => !known.has(t.id)), ...current.terminals],
            activeId: current.activeId ?? activeId,
          },
        };
      });
      return terminals.map((t) => t.id);
    })();
    restoresRef.current.set(instanceId, restore);
    setRestoring((prev) => (prev.has(instanceId) ? prev : new Set(prev).add(instanceId)));
    void restore.finally(done);
    return restore;
  }, []);

  // All keys, not only the workspace on screen: a pty nobody reattaches is
  // reaped when its lease runs out, running command and all.
  useEffect(() => {
    for (const key of keysToRestore()) void restoreTerminals(key);
  }, [restoreTerminals]);

  const setTerminalPtyId = useCallback(
    (instanceId: string, terminalId: string, ptyId: string | null) => {
      setSessions((prev) => {
        const current = prev[instanceId];
        const tab = current?.terminals.find((t) => t.id === terminalId);
        if (!current || !tab || (tab.ptyId ?? null) === ptyId) return prev;
        const terminals = current.terminals.map((t) => {
          if (t.id !== terminalId) return t;
          const next: TerminalTabInfo = { ...t };
          if (ptyId) next.ptyId = ptyId;
          else delete next.ptyId;
          return next;
        });
        return { ...prev, [instanceId]: { ...current, terminals } };
      });
    },
    [],
  );

  const closeSession = useCallback((instanceId: string) => {
    hydratedRef.current.delete(instanceId);
    if (typeof window !== 'undefined') {
      clearWorkspaceLayout(window.localStorage, instanceId);
    }
    setSessions((prev) => {
      if (!(instanceId in prev)) return prev;
      const next = { ...prev };
      delete next[instanceId];
      return next;
    });
  }, []);

  const closeTerminalsIn = useCallback(
    (folder: MachineFolder) => {
      const keys = new Set([
        ...Object.keys(sessionsRef.current),
        ...listSavedTerminalKeys(window.localStorage),
      ]);
      for (const key of keys) {
        const workspaceKey = workspaceOfTerminals(key);
        if (workspaceKey !== null && workspaceIsIn(workspaceKey, folder)) closeSession(key);
      }
    },
    [closeSession],
  );

  const closeTerminal = useCallback((instanceId: string, terminalId: string) => {
    setSessions((prev) => {
      const current = prev[instanceId];
      if (!current) return prev;
      const index = current.terminals.findIndex((t) => t.id === terminalId);
      const terminals = current.terminals.filter((t) => t.id !== terminalId);
      const activeId =
        current.activeId === terminalId
          ? terminals.length
            ? terminals[Math.min(index, terminals.length - 1)].id
            : null
          : current.activeId;
      return { ...prev, [instanceId]: { terminals, activeId } };
    });
  }, []);

  const setActiveTerminal = useCallback((instanceId: string, terminalId: string | null) => {
    setSessions((prev) => {
      const current = prev[instanceId] ?? EMPTY_SESSION_TERMINALS;
      if (current.activeId === terminalId) return prev;
      return { ...prev, [instanceId]: { ...current, activeId: terminalId } };
    });
  }, []);

  const attachViewport = useCallback((instanceId: string, el: HTMLElement | null) => {
    setViewport((prev) => {
      if (el === null) {
        // Only clear our own registration — a new page may have attached first.
        return prev?.instanceId === instanceId ? null : prev;
      }
      if (prev !== null && prev.instanceId === instanceId && prev.el === el) return prev;
      return { instanceId, el };
    });
  }, []);

  const attachTerminalViewport = useCallback((instanceId: string, terminalId: string, el: HTMLElement | null) => {
    const paneKey = `${instanceId}:${terminalId}`;
    setTerminalViewports((prev) => {
      if (el === null) {
        if (!prev.has(paneKey)) return prev;
        const next = new Map(prev);
        next.delete(paneKey);
        return next;
      }
      if (prev.get(paneKey) === el) return prev;
      const next = new Map(prev);
      next.set(paneKey, el);
      return next;
    });
  }, []);

  const remeasure = useCallback(() => setMeasureTick((n) => n + 1), []);

  const focusTerminal = useCallback((instanceId: string, terminalId?: string) => {
    const attempt = (triesLeft: number) => {
      const session = sessionsRef.current[instanceId];
      const targetId = terminalId ?? session?.activeId ?? session?.terminals[0]?.id;
      if (targetId) {
        const pane = paneElsRef.current.get(`${instanceId}:${targetId}`);
        const textarea = pane?.querySelector('textarea');
        if (textarea) {
          textarea.focus();
          // A just-revealed pane is display:none for a beat (the keep-alive
          // layer sets its rect in a passive effect), and focus() is a no-op on
          // a hidden textarea — so only stop once focus has actually landed.
          if (document.activeElement === textarea) return;
        }
      }
      if (triesLeft > 0) setTimeout(() => attempt(triesLeft - 1), 50);
    };
    // Defer the first pass: an active-tab switch is queued, not yet in state, so
    // reading it synchronously would target (and briefly focus) the outgoing,
    // still-on-screen terminal. One macrotask lets the render commit first.
    setTimeout(() => attempt(40), 0); // ~2s: covers panel open + xterm's async load
  }, []);

  const api = useMemo(
    () => ({
      sessions,
      addTerminal,
      closeTerminal,
      setActiveTerminal,
      restoreTerminals,
      restoring,
      closeSession,
      closeTerminalsIn,
      attachViewport,
      attachTerminalViewport,
      remeasure,
      focusTerminal,
    }),
    [
      sessions,
      addTerminal,
      closeTerminal,
      setActiveTerminal,
      restoreTerminals,
      restoring,
      closeSession,
      closeTerminalsIn,
      attachViewport,
      attachTerminalViewport,
      remeasure,
      focusTerminal,
    ],
  );

  return (
    <TerminalSessionsContext.Provider value={api}>
      {children}
      {Object.entries(sessions).flatMap(([instanceId, session]) =>
        session.terminals.map((info) => {
          const paneKey = `${instanceId}:${info.id}`;
          return (
            <TerminalKeepAlive
              key={paneKey}
              info={info}
              onPtyIdChange={(ptyId) => setTerminalPtyId(instanceId, info.id, ptyId)}
              registerEl={(el) => {
                if (el === null) paneElsRef.current.delete(paneKey);
                else paneElsRef.current.set(paneKey, el);
              }}
              viewportEl={
                terminalViewports.get(paneKey) ??
                (viewport !== null && viewport.instanceId === instanceId && session.activeId === info.id
                  ? viewport.el
                  : null)
              }
              measureTick={measureTick}
            />
          );
        }),
      )}
    </TerminalSessionsContext.Provider>
  );
}

/** Cuts `box` down to the part of it inside `clip`. */
function clipInset(box: DOMRect, clip: DOMRect): string {
  const sides = [clip.top - box.top, box.right - clip.right, box.bottom - clip.bottom, clip.left - box.left];
  return sides.some((side) => side > 0) ? `inset(${sides.map((side) => `${Math.max(0, side)}px`).join(' ')})` : 'none';
}

/** One keep-alive pane: mounted for the tab's whole life, shown as a fixed
    overlay tracking the registered viewport, display:none otherwise. */
function TerminalKeepAlive({
  info,
  onPtyIdChange,
  viewportEl,
  registerEl,
  measureTick,
}: {
  info: TerminalTabInfo;
  onPtyIdChange: (ptyId: string | null) => void;
  viewportEl: HTMLElement | null;
  registerEl: (el: HTMLElement | null) => void;
  /** Bumped when the viewports may have moved. */
  measureTick: number;
}) {
  // Pass a FACTORY, not an instance: the pane creates a fresh transport per
  // mount so React StrictMode's dev-only remount can't spawn onto a transport
  // its own cleanup already killed. Stable per machineId; the pane reads it via
  // a ref at effect start, so its identity doesn't drive re-spawns.
  const createTransport = useCallback(
    () => createRpcPtyTransport(getPtyRpc(info.machineId)),
    [info.machineId],
  );

  const [rect, setRect] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
  const paneRef = useRef<HTMLDivElement | null>(null);

  // While a panel slides, its terminal moves with it: written straight to the
  // node, as state would land a frame late.
  useEffect(() => {
    if (viewportEl === null) return;
    return onLayoutFrame(() => {
      const pane = paneRef.current;
      if (!pane) return;
      const box = viewportEl.getBoundingClientRect();
      const clip = viewportEl.closest('[data-pane]')?.getBoundingClientRect() ?? box;
      Object.assign(pane.style, {
        top: `${box.top}px`,
        left: `${box.left}px`,
        width: `${box.width}px`,
        height: `${box.height}px`,
        clipPath: clipInset(box, clip),
      });
    });
  }, [viewportEl]);

  useEffect(() => {
    if (viewportEl === null) {
      setRect(null);
      return;
    }
    const update = () => {
      const r = viewportEl.getBoundingClientRect();
      setRect((prev) =>
        prev && prev.top === r.top && prev.left === r.left && prev.width === r.width && prev.height === r.height
          ? prev
          : { top: r.top, left: r.left, width: r.width, height: r.height },
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(viewportEl);
    window.addEventListener('resize', update);
    // Capture-phase scroll: the viewport can move without resizing (e.g. a
    // scrollable ancestor); rare in the panel, cheap to cover.
    window.addEventListener('scroll', update, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [viewportEl, measureTick]);

  const visible = viewportEl !== null && rect !== null;

  return (
    <div
      data-terminal-pane
      data-terminal-id={info.id}
      ref={(el) => {
        paneRef.current = el;
        registerEl(el);
      }}
      style={
        visible
          ? {
              position: 'fixed',
              top: rect.top,
              left: rect.left,
              width: rect.width,
              height: rect.height,
              // Above the overlay-mode panel (z-40), below menus/dialogs (z-50).
              zIndex: 45,
            }
          : { display: 'none' }
      }
    >
      <TerminalPane
        createTransport={createTransport}
        cwd={info.cwd}
        initialInput={info.initialInput}
        ptyId={info.ptyId}
        onPtyIdChange={onPtyIdChange}
      />
    </div>
  );
}
