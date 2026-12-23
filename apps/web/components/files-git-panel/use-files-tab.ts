'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FileEntry } from './rpc';
import { loadExpansion, saveExpansion, loadFileTabs, saveFileTabs } from './panel-storage';
import { ancestorPaths } from './tree';
import { nextActiveAfterClose, type OpenFile, type DiffBaseRef } from './file-tabs';
import {
  fileViewState,
  readAutosavePref,
  readDiffBaseRefPref,
  writeAutosavePref,
  writeDiffBaseRefPref,
  type FileView,
} from './workspace-files';
import { useWorkspaceFiles } from './use-workspace-files';

// The viewer imports this name; keep it as an alias of the tab shape.
export type FileViewState = OpenFile;

interface UseFilesTabArgs {
  machineId: string | null;
  cwd: string | null;
  instanceId: string;
}

interface UseFilesTabApi {
  listings: ReadonlyMap<string, FileEntry[] | null>;
  expanded: Set<string>;
  listingErrors: ReadonlyMap<string, string>;
  rootError: string | null;
  openFiles: OpenFile[];
  activeFilePath: string | null;
  activeFile: OpenFile | null;
  toggleDir: (path: string) => void;
  revealDir: (dirPath: string) => void;
  /** Open (or focus) a file tab. `opts.mode` picks the initial surface — the
   * Changes list passes `'diff'` to open the editable diff; the Files tree omits
   * it, so a new tab defaults to `'edit'` and an already-open tab keeps its mode.
   * `opts.preview` (single click) reuses the one preview slot; omitting it (double
   * click) opens/commits a permanent tab. */
  openFile: (
    path: string,
    opts?: {
      mode?: 'edit' | 'diff';
      preview?: boolean;
      /** Where a *freshly-opened* tab should start (session restore, or a file
       *  link that named a line). An already-open tab keeps its position. */
      scrollLine?: number;
      scrollOffset?: number;
    },
  ) => void;
  activateFile: (path: string | null) => void;
  /** Remember the top scroll anchor of a tab (line + sub-line px offset), so
   * re-showing it (or reopening the session) restores the scroll position. */
  setScrollAnchor: (path: string, line: number, offset: number) => void;
  closeFileTab: (path: string) => void;
  refreshAll: () => void;
  /** Flip a tab between the plain editor and the editable diff; lazily loads the
   * baseline the first time diff is shown. */
  setViewMode: (path: string, mode: 'edit' | 'diff') => void;
  /** Switch the diff baseline (HEAD ⇄ staged index) for a tab and reload it.
   * Only meaningful for a file with staged changes. */
  setDiffBaseRef: (path: string, baseRef: DiffBaseRef) => void;
  // ── Editing ──
  /** Autosave preference (default off). The engine honours it; the UI toggle is
   * currently hidden, but the option is kept for a future settings surface. */
  autosaveEnabled: boolean;
  setAutosaveEnabled: (on: boolean) => void;
  updateDraft: (path: string, content: string) => void;
  saveFile: (path: string, opts?: { force?: boolean }) => void;
  /** Replace the buffer with the current on-disk content (banner "Reload"). */
  reloadFromDisk: (path: string) => void;
}

function patchView(tabs: FileView[], path: string, patch: Partial<Omit<FileView, 'path'>>): FileView[] {
  const i = tabs.findIndex((t) => t.path === path);
  if (i < 0) return tabs;
  const next = tabs.slice();
  next[i] = { ...next[i], ...patch, path };
  return next;
}

let holderCount = 0;

/**
 * One session's files panel: its file tree expansion and its open file tabs
 * (which, in what order, preview, edit or diff, scroll position). The files'
 * content and unsaved edits live in the workspace's shared store
 * (workspace-files.ts); this panel holds the ones its tabs show.
 */
export function useFilesTab(args: UseFilesTabArgs): UseFilesTabApi {
  const { machineId, cwd, instanceId } = args;
  const { store, snapshot } = useWorkspaceFiles(machineId, cwd);
  const [holder] = useState(() => `files-panel-${++holderCount}`);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [tabs, setTabs] = useState<FileView[]>([]);
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [autosaveEnabled, setAutosaveEnabledState] = useState(false);
  // Restore runs once per session; `hydratedInstance` (state, not a ref) gates
  // persistence so the save effect never fires until the restored tabs have
  // actually landed — otherwise it would read the empty pre-restore list and
  // wipe the saved layout in the same commit that schedules the restore.
  const restoredRef = useRef<string | null>(null);
  const [hydratedInstance, setHydratedInstance] = useState<string | null>(null);
  const storeRef = useRef(store);
  const snapshotRef = useRef(snapshot);
  const tabsRef = useRef(tabs);
  storeRef.current = store;
  snapshotRef.current = snapshot;
  tabsRef.current = tabs;
  // The paths this panel holds open in the store. Opening is immediate (the
  // baseline fetch needs the buffer there); releasing follows the tab list.
  const heldRef = useRef<Set<string>>(new Set());

  const hold = useCallback(
    (path: string) => {
      const s = storeRef.current;
      if (!s) return;
      heldRef.current.add(path);
      s.open(path, holder);
    },
    [holder],
  );

  useEffect(() => {
    if (!store) return;
    const want = new Set(tabs.map((t) => t.path));
    for (const path of want) {
      if (!heldRef.current.has(path)) {
        heldRef.current.add(path);
        store.open(path, holder);
      }
    }
    for (const path of [...heldRef.current]) {
      if (!want.has(path)) {
        heldRef.current.delete(path);
        store.release(path, holder);
      }
    }
  }, [store, tabs, holder]);

  // Another workspace, or gone: let go of everything this panel held.
  useEffect(() => {
    if (!store) return;
    const held = heldRef.current;
    return () => {
      for (const path of held) store.release(path, holder);
      held.clear();
    };
  }, [store, holder]);

  // The file on screen is polled for on-disk changes even when read-only.
  useEffect(() => {
    if (!store || !activeFilePath) return;
    store.setShown(activeFilePath, holder, true);
    return () => store.setShown(activeFilePath, holder, false);
  }, [store, activeFilePath, holder]);

  // Hydrate expansion state when instance changes.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    setExpanded(loadExpansion(window.localStorage, instanceId));
  }, [instanceId]);

  const persistExpansion = useCallback(
    (next: Set<string>) => {
      if (typeof window !== 'undefined') {
        saveExpansion(window.localStorage, instanceId, next);
      }
    },
    [instanceId],
  );

  // Reset the tab list and refresh the root listing whenever the target
  // workspace or session changes. The listings themselves are the
  // workspace's, so a session switch within one folder keeps them on screen
  // while the root reloads. Re-arms the once-per-session restore below: under
  // React StrictMode (dev) the mount effects fire twice — reset → restore →
  // reset → restore — and without re-arming, the second reset would wipe the
  // just-restored tabs while the second restore skipped.
  useEffect(() => {
    setTabs([]);
    setActiveFilePath(null);
    restoredRef.current = null;
    if (store) void store.fetchListing('');
  }, [store, instanceId]);

  const toggleDir = useCallback(
    (path: string) => {
      setExpanded((prev) => {
        const next = new Set(prev);
        const wasExpanded = next.has(path);
        if (wasExpanded) {
          next.delete(path);
        } else {
          next.add(path);
        }
        persistExpansion(next);
        if (!wasExpanded) {
          void storeRef.current?.fetchListing(path);
        }
        return next;
      });
    },
    [persistExpansion],
  );

  // Expand the tree from the root down to `dirPath`, fetching any ancestor
  // listing not already cached. Idempotent — never collapses. Backs the
  // breadcrumb's "open this folder in the drawer" click.
  const revealDir = useCallback(
    (dirPath: string) => {
      const prefixes = ancestorPaths(dirPath);
      if (prefixes.length === 0) return;
      setExpanded((prev) => {
        const next = new Set(prev);
        for (const p of prefixes) next.add(p);
        persistExpansion(next);
        return next;
      });
      for (const p of prefixes) {
        if (!Array.isArray(snapshotRef.current.listings.get(p))) void storeRef.current?.fetchListing(p);
      }
    },
    [persistExpansion],
  );

  // Load the tab's diff baseline unless it's loading or loaded. A tab's first
  // diff adopts the user's remembered HEAD-vs-staged preference (index == HEAD
  // for an unstaged file, so this is a no-op there); a retry after an error
  // keeps whatever ref the tab is on.
  const ensureBase = useCallback((path: string) => {
    const s = storeRef.current;
    if (!s) return;
    const ref = tabsRef.current.find((t) => t.path === path)?.baseRef ?? readDiffBaseRefPref();
    setTabs((prev) => {
      const tab = prev.find((t) => t.path === path);
      return tab && tab.baseRef === null ? patchView(prev, path, { baseRef: ref }) : prev;
    });
    s.ensureBase(path, ref);
  }, []);

  // Open a file as a tab (or focus it if already open).
  //  - `opts.mode` picks the surface: the Changes list/switcher pass `'diff'`;
  //    the tree omits it (new tab → 'edit', existing tab keeps its mode).
  //  - `opts.preview` (single click) reuses the one preview slot: a clean
  //    preview tab is replaced in place, so browsing files doesn't pile up tabs.
  //    A non-preview open (double click) opens/commits a permanent tab.
  const openFile = useCallback(
    (
      path: string,
      opts?: {
        mode?: 'edit' | 'diff';
        preview?: boolean;
        scrollLine?: number;
        scrollOffset?: number;
      },
    ) => {
      const mode = opts?.mode;
      const preview = opts?.preview ?? false;
      setActiveFilePath(path);
      const current = tabsRef.current;
      const existing = current.find((t) => t.path === path);
      if (existing) {
        const patch: Partial<Omit<FileView, 'path'>> = {};
        if (mode && existing.viewMode !== mode) patch.viewMode = mode;
        if (!preview && existing.preview) patch.preview = false; // double-click promotes
        if (Object.keys(patch).length > 0) setTabs((prev) => patchView(prev, path, patch));
        // Re-reads a tab that failed to load; a loaded one stays as it is.
        hold(path);
        if ((mode ?? existing.viewMode) === 'diff') ensureBase(path);
        return;
      }
      // Only used when opening a *fresh* tab (session restore, a file link) —
      // an already-open tab keeps whatever scroll position it currently has.
      const entry: FileView = {
        path,
        viewMode: mode ?? 'edit',
        baseRef: null,
        preview,
        scrollLine: opts?.scrollLine,
        scrollOffset: opts?.scrollOffset,
      };
      if (preview) {
        const prevPreview = current.find((t) => t.preview);
        const prevDirty = prevPreview
          ? (snapshotRef.current.buffers.get(prevPreview.path)?.dirty ?? false)
          : false;
        if (prevPreview && !prevDirty) {
          // Reuse the clean preview slot in place (keeps tab order stable).
          setTabs((prev) => {
            const i = prev.findIndex((t) => t.path === prevPreview.path);
            if (i < 0) return prev;
            const next = prev.slice();
            next[i] = { path, viewMode: mode ?? 'edit', baseRef: null, preview: true };
            return next;
          });
          hold(path);
          if (mode === 'diff') ensureBase(path);
          return;
        }
        if (prevPreview) {
          // Protect unsaved edits: promote the dirty preview, open a new one.
          setTabs((prev) => patchView(prev, prevPreview.path, { preview: false }));
        }
      }
      setTabs((prev) => (prev.some((t) => t.path === path) ? prev : [...prev, entry]));
      hold(path);
      if (mode === 'diff') ensureBase(path);
    },
    [hold, ensureBase],
  );

  const setViewMode = useCallback(
    (path: string, mode: 'edit' | 'diff') => {
      setTabs((prev) => patchView(prev, path, { viewMode: mode }));
      if (mode === 'diff') ensureBase(path);
    },
    [ensureBase],
  );

  // Flip which revision the diff is compared against (HEAD ⇄ staged index) and
  // reload the baseline for the new ref. The choice is also remembered
  // globally, so the next diff a user opens starts on the same baseline.
  const setDiffBaseRef = useCallback((path: string, baseRef: DiffBaseRef) => {
    writeDiffBaseRefPref(baseRef);
    setTabs((prev) => patchView(prev, path, { baseRef }));
    void storeRef.current?.fetchBase(path, baseRef);
  }, []);

  const activateFile = useCallback((path: string | null) => setActiveFilePath(path), []);

  // Remember the top scroll anchor of a tab's surface (reported by the viewer as
  // the user scrolls). Kept on the tab so it persists per session and restores
  // when the tab is re-shown. A no-op when unchanged, so the stream of scroll
  // reports doesn't churn state or re-persist needlessly. At the top of the file
  // (line 1) the anchor is cleared so a fresh open starts at the top.
  const setScrollAnchor = useCallback((path: string, line: number, offset: number) => {
    setTabs((prev) => {
      const i = prev.findIndex((t) => t.path === path);
      if (i < 0) return prev;
      const nextLine = line > 1 ? line : undefined;
      const nextOffset = nextLine !== undefined && offset > 0 ? offset : undefined;
      if (prev[i].scrollLine === nextLine && prev[i].scrollOffset === nextOffset) return prev;
      const next = prev.slice();
      next[i] = { ...next[i], scrollLine: nextLine, scrollOffset: nextOffset };
      return next;
    });
  }, []);

  const closeFileTab = useCallback((path: string) => {
    setActiveFilePath((prev) => nextActiveAfterClose(tabsRef.current, prev, path));
    setTabs((prev) => prev.filter((t) => t.path !== path));
  }, []);

  const refreshAll = useCallback(() => {
    const s = storeRef.current;
    if (!s) return;
    void s.fetchListing('');
    for (const path of expanded) {
      void s.fetchListing(path);
    }
    // Never refetch a file that's mid-edit — it would blow away the unsaved
    // buffer. The poll keeps editing buffers fresh via a non-destructive path.
    if (activeFilePath) {
      const buffer = snapshotRef.current.buffers.get(activeFilePath);
      if (!buffer?.editing) void s.reload(activeFilePath);
      // Diff tabs leave the working side alone (unsaved edits), but the baseline
      // may have moved (a commit, or a stage/unstage when comparing against the
      // index), so refresh the diff's "original" for the tab's current ref.
      const tab = tabsRef.current.find((t) => t.path === activeFilePath);
      if (tab?.viewMode === 'diff') void s.fetchBase(activeFilePath, tab.baseRef ?? 'HEAD');
    }
  }, [expanded, activeFilePath]);

  // ── Editing ───────────────────────────────────────────────────────────────

  // Persisted (global) autosave preference; the store reads it on each edit.
  useEffect(() => {
    setAutosaveEnabledState(readAutosavePref());
  }, []);
  const setAutosaveEnabled = useCallback((on: boolean) => {
    setAutosaveEnabledState(on);
    writeAutosavePref(on);
  }, []);

  const updateDraft = useCallback((path: string, content: string) => {
    const dirty = storeRef.current?.updateDraft(path, content) ?? false;
    // Editing a preview tab commits it — otherwise the next single-click would
    // discard the unsaved change by reusing its slot.
    if (dirty) {
      setTabs((prev) => {
        const tab = prev.find((t) => t.path === path);
        return tab?.preview ? patchView(prev, path, { preview: false }) : prev;
      });
    }
  }, []);

  const saveFile = useCallback((path: string, opts?: { force?: boolean }) => {
    void storeRef.current?.save(path, opts);
  }, []);

  const reloadFromDisk = useCallback((path: string) => {
    void storeRef.current?.takeDiskContent(path);
  }, []);

  // Restore persisted file tabs once per session (desktop). Declared after the
  // reset effect above, so it runs later in the same effect flush and the
  // reset's `setTabs([])` doesn't undo the reopened tabs. A file that no
  // longer exists on disk reopens as an error tab.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!store) return;
    if (restoredRef.current === instanceId) return;
    restoredRef.current = instanceId;
    const saved = loadFileTabs(window.localStorage, instanceId);
    if (saved.openFiles.length > 0) {
      // Reopen each tab in its saved surface so a diff reopens as a diff (which
      // also refetches its baseline via openFile's diff path).
      for (const tab of saved.openFiles)
        openFile(tab.path, {
          mode: tab.viewMode,
          scrollLine: tab.scrollLine,
          scrollOffset: tab.scrollOffset,
        });
      if (saved.activeFile) activateFile(saved.activeFile);
    }
    // Flip the persistence gate in a *later* commit (a state change forces a
    // re-render), by which point the reopened tabs have committed.
    setHydratedInstance(instanceId);
  }, [instanceId, store, openFile, activateFile]);

  // Persist open file tabs — gated on hydration so the empty pre-restore list
  // is never written over the saved layout.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (hydratedInstance !== instanceId) return;
    saveFileTabs(window.localStorage, instanceId, {
      openFiles: tabs.map((f) => ({
        path: f.path,
        viewMode: f.viewMode,
        ...(f.scrollLine != null ? { scrollLine: f.scrollLine } : {}),
        ...(f.scrollOffset != null ? { scrollOffset: f.scrollOffset } : {}),
      })),
      activeFile: activeFilePath,
    });
  }, [tabs, activeFilePath, hydratedInstance, instanceId]);

  const openFiles = useMemo(
    () => tabs.map((t) => fileViewState(t, snapshot.buffers, snapshot.bases)),
    [tabs, snapshot.buffers, snapshot.bases],
  );
  const activeFile = activeFilePath
    ? (openFiles.find((f) => f.path === activeFilePath) ?? null)
    : null;

  return {
    listings: snapshot.listings,
    expanded,
    listingErrors: snapshot.listingErrors,
    rootError: snapshot.rootError,
    openFiles,
    activeFilePath,
    activeFile,
    toggleDir,
    revealDir,
    openFile,
    activateFile,
    setScrollAnchor,
    closeFileTab,
    refreshAll,
    setViewMode,
    setDiffBaseRef,
    autosaveEnabled,
    setAutosaveEnabled,
    updateDraft,
    saveFile,
    reloadFromDisk,
  };
}
