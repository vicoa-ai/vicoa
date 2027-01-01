'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileSearchPalette } from '@/components/dashboard/file-search-palette';
import { useDesktopWindows } from '@/components/desktop/window-chrome';
import { workspacePath } from '@/components/files-git-panel/git-repos';
import { basename } from '@/components/files-git-panel/panel-parts';
import { useWorkspaceFiles } from '@/components/files-git-panel/use-workspace-files';
import { ancestorPaths } from '@/components/files-git-panel/tree';
import { useTerminalSessions } from '@/components/terminal-pane/terminal-sessions';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { closePage, focusPage, openPage, takesLinkTo } from '@/lib/browser/pages';
import { isAgentWorkspace } from '@/lib/agent-chat-paths';
import { clearAnnotationHandoff } from '@/lib/chat-annotations';
import { getDesktopBrowserBridge } from '@/lib/desktop-browser';
import { clearPromptDraft, newChatDraftKey } from '@/lib/new-session-draft';
import { toast } from '@/lib/toast';
import { getDesktopConfig } from '@/lib/runtime-config';
import {
  activateTab,
  allGroups,
  closeTab as closeLayoutTab,
  findGroup,
  findTabById,
  isSideGroup,
  newId,
  openBeside as openLayoutBeside,
  openInGroup,
  openNewChat,
  openTab,
  pruneTabs,
  tabKey,
  type TabRef,
  type WorkspaceLayout,
} from '@/lib/workspace/layout';
import { treeStorageKey } from '@/lib/workspace/persist';
import { onOpenUrlRequest } from '@/lib/workspace/session-signals';
import { terminalsKeyOf, type WorkspaceIdentity } from '@/lib/workspace/workspace-key';
import { useWorkspaceShortcuts } from './use-workspace-shortcuts';
import { useWorkspaceGit } from './use-workspace-git';
import type { FocusedDir, OpenOptions, RevealRequest, WorkspaceApi } from './workspace-context';

function fileHolder(tabId: string): string {
  return `ws-${tabId}`;
}

function readExpanded(key: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(treeStorageKey(key));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === 'string') : []);
  } catch {
    return new Set(); // Unreadable or blocked: start collapsed.
  }
}

function writeExpanded(key: string, expanded: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(treeStorageKey(key), JSON.stringify([...expanded]));
  } catch {
    // Storage full or blocked: the tree just opens collapsed next time.
  }
}

export interface WorkspaceApiInput {
  /** What the workspace shows: its folder, or a chat-only stand-in. */
  identity: WorkspaceIdentity;
  /** The workspace its folder makes it: the Files tree's open folders and the
   *  terminals live under this. Null until a session's folder is known. */
  key: string | null;
  instanceId: string;
  agentProfileId?: string | null;
  isOwner: boolean;
  chats: boolean;
  projectId: string | null;
  layout: WorkspaceLayout;
  update: (change: (layout: WorkspaceLayout) => WorkspaceLayout) => void;
  sideShown: boolean;
  toggleSide: () => void;
  startTaskSession: WorkspaceApi['startTaskSession'];
  /** The machine answers, so the file finder can search it. */
  machineOnline: boolean;
}

export interface WorkspaceRuntime {
  api: WorkspaceApi;
  /** A new terminal tab beside `fromGroupId`, or in it with `here`; typed
   *  into first with `initialInput`. */
  openTerminal: (fromGroupId: string, opts?: { here?: boolean; initialInput?: string }) => void;
  /** Dialogs to draw beside the layout. */
  dialogs: React.ReactNode;
}

/**
 * Everything a workspace's tabs reach (its files, git, terminals, the tree's
 * open folders, opening and closing tabs) for a layout kept elsewhere: a
 * session's workspace, or the new-session page's side panel. Also listens
 * for the workspace's keyboard shortcuts.
 */
export function useWorkspaceApi(input: WorkspaceApiInput): WorkspaceRuntime {
  const { identity, key, instanceId, layout, update } = input;
  const wsMachineId = identity.machineId;
  const wsCwd = identity.cwd;

  // ── Files, Changes, history ───────────────────────────────────────────────
  // Git status is read only while something shows it (Changes, Files, a file
  // tab), not on every session visit.
  const { needsGit, hasChanges } = useMemo(() => {
    const kinds = new Set(allGroups(layout.root).flatMap((g) => g.tabs.map((t) => t.ref.kind)));
    return {
      needsGit: kinds.has('changes') || kinds.has('files') || kinds.has('file'),
      hasChanges: kinds.has('changes'),
    };
  }, [layout.root]);
  const files = useWorkspaceFiles(wsMachineId, wsCwd);
  const {
    git,
    commits,
    repo: gitRepo,
    refresh: refreshGit,
  } = useWorkspaceGit({
    machineId: needsGit ? wsMachineId : null,
    cwd: needsGit ? wsCwd : null,
    workspaceKey: key,
    comparing: hasChanges,
  });
  const shownRepo = gitRepo.repo;

  const [expansion, setExpansion] = useState<{ key: string | null; dirs: ReadonlySet<string> }>(() => ({
    key: null,
    dirs: new Set(),
  }));
  // Set during render: child effects run first, so an effect here would undo
  // the folders a file tab opens in the tree as it mounts.
  let currentExpansion = expansion;
  if (expansion.key !== key) {
    currentExpansion = { key, dirs: key ? readExpanded(key) : new Set() };
    setExpansion(currentExpansion);
  }
  const expanded = currentExpansion.dirs;
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const changeExpanded = useCallback((change: (dirs: Set<string>) => void) => {
    setExpansion((prev) => {
      const dirs = new Set(prev.dirs);
      change(dirs);
      if (prev.key) writeExpanded(prev.key, dirs);
      return { ...prev, dirs };
    });
  }, []);
  const filesStore = files.store;
  const toggleDir = useCallback(
    (path: string) => {
      const opening = !expandedRef.current.has(path);
      changeExpanded((dirs) => {
        if (opening) dirs.add(path);
        else dirs.delete(path);
      });
      if (opening) void filesStore?.fetchListing(path);
    },
    [filesStore, changeExpanded],
  );
  const revealDir = useCallback(
    (dirPath: string) => {
      const prefixes = ancestorPaths(dirPath);
      if (prefixes.length === 0) return;
      changeExpanded((dirs) => {
        for (const p of prefixes) dirs.add(p);
      });
      for (const p of prefixes) {
        if (!Array.isArray(filesStore?.getSnapshot().listings.get(p))) void filesStore?.fetchListing(p);
      }
    },
    [filesStore, changeExpanded],
  );
  const collapseAll = useCallback(() => changeExpanded((dirs) => dirs.clear()), [changeExpanded]);
  const [focused, setFocused] = useState<FocusedDir | null>(null);
  const focusDir = useCallback(
    (dirPath: string) => {
      revealDir(dirPath);
      setFocused((prev) => ({ path: dirPath, nonce: (prev?.nonce ?? 0) + 1, at: Date.now() }));
    },
    [revealDir],
  );

  const { changedStatus, changedDirs, partlyStagedPaths } = useMemo(() => {
    const statusMap = new Map<string, string>();
    const dirs = new Set<string>();
    const partlyStaged = new Set<string>();
    const s = git.status;
    if (s) {
      for (const list of [s.staged, s.unstaged, s.untracked]) {
        for (const e of list) {
          if (e.path.endsWith('/')) continue;
          const path = workspacePath(shownRepo, e.path);
          if (!statusMap.has(path)) statusMap.set(path, e.status);
          const slash = path.lastIndexOf('/');
          if (slash > 0) for (const dir of ancestorPaths(path.slice(0, slash))) dirs.add(dir);
        }
      }
      const staged = new Set(s.staged.map((e) => e.path));
      for (const e of s.unstaged) if (staged.has(e.path)) partlyStaged.add(workspacePath(shownRepo, e.path));
    }
    return { changedStatus: statusMap, changedDirs: dirs, partlyStagedPaths: partlyStaged };
  }, [git.status, shownRepo]);
  const dirtyPaths = useMemo(() => {
    const out = new Set<string>();
    for (const [path, buffer] of files.snapshot.buffers) if (buffer.dirty) out.add(path);
    return out;
  }, [files.snapshot.buffers]);

  // Each file tab holds its buffer in the workspace store for as long as the
  // tab is open, shown or not: an unsaved edit in a tab behind another stays.
  // A tab on screen is "shown", which keeps its file polled for outside edits.
  const visibleGroupIds = useMemo(() => {
    if (layout.maximizedGroupId) return new Set([layout.maximizedGroupId]);
    return new Set(allGroups(layout.root).filter((g) => !layout.sideHidden || !isSideGroup(g)).map((g) => g.id));
  }, [layout]);
  const heldRef = useRef(new Map<string, { path: string; shown: boolean }>());
  useEffect(() => {
    const store = filesStore;
    if (!store) return;
    const next = new Map<string, { path: string; shown: boolean }>();
    for (const group of allGroups(layout.root)) {
      for (const tab of group.tabs) {
        if (tab.ref.kind !== 'file') continue;
        const shown = visibleGroupIds.has(group.id) && group.activeTabId === tab.id;
        next.set(fileHolder(tab.id), { path: tab.ref.path, shown });
      }
    }
    const held = heldRef.current;
    for (const [holder, h] of held) {
      if (next.get(holder)?.path !== h.path) store.release(h.path, holder);
    }
    for (const [holder, h] of next) {
      const before = held.get(holder);
      if (before?.path !== h.path) store.open(h.path, holder);
      if (before?.path !== h.path || before.shown !== h.shown) store.setShown(h.path, holder, h.shown);
    }
    heldRef.current = next;
  }, [filesStore, layout.root, visibleGroupIds]);
  useEffect(() => {
    const store = filesStore;
    return () => {
      if (!store) return;
      for (const [holder, h] of heldRef.current) store.release(h.path, holder);
      heldRef.current = new Map();
    };
  }, [filesStore]);

  const refreshAll = useCallback(() => {
    const store = filesStore;
    if (store) {
      store.refreshListings(expandedRef.current);
      // A file mid-edit is never refetched: that would drop the unsaved buffer
      // (the poll keeps editing buffers fresh without that).
      for (const { path, shown } of heldRef.current.values()) {
        if (!shown) continue;
        if (!store.getSnapshot().buffers.get(path)?.editing) void store.reload(path);
      }
    }
    refreshGit();
  }, [filesStore, refreshGit]);
  const refreshAllRef = useRef(refreshAll);
  refreshAllRef.current = refreshAll;
  const needsGitRef = useRef(needsGit);
  needsGitRef.current = needsGit;

  const refreshGitRef = useRef(git.refresh);
  refreshGitRef.current = git.refresh;
  useEffect(() => filesStore?.onSaved(() => refreshGitRef.current()), [filesStore]);

  // The end of an agent's turn is when its edits and commits have landed;
  // nothing else says "the repo changed". A hidden page waits for visibility.
  const workingRef = useRef(new Map<string, boolean>());
  const reportAgentWorking = useCallback((id: string, working: boolean) => {
    const was = workingRef.current.get(id) === true;
    workingRef.current.set(id, working);
    if (was && !working && needsGitRef.current && document.visibilityState === 'visible') {
      refreshAllRef.current();
    }
  }, []);
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && needsGitRef.current) refreshAllRef.current();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // ── Terminals ─────────────────────────────────────────────────────────────
  const isWindows = useDesktopWindows();
  const desktop = getDesktopConfig() !== null;
  const canUseTerminal = identity.hasFolder && (desktop || wsMachineId !== null) && !isWindows;
  const terminalKey = terminalsKeyOf(key ?? `pending:${instanceId}`);
  const {
    sessions: terminalSessions,
    addTerminal,
    closeTerminal,
    focusTerminal,
    restoreTerminals,
  } = useTerminalSessions();
  const terminalSessionsRef = useRef(terminalSessions);
  terminalSessionsRef.current = terminalSessions;
  useEffect(() => {
    let cancelled = false;
    void restoreTerminals(terminalKey).then((restored) => {
      if (cancelled) return;
      const live = new Set([
        ...restored,
        ...(terminalSessionsRef.current[terminalKey]?.terminals ?? []).map((t) => t.id),
      ]);
      update((l) => pruneTabs(l, (ref) => ref.kind !== 'terminal' || live.has(ref.terminalId)));
    });
    return () => {
      cancelled = true;
    };
  }, [terminalKey, update, restoreTerminals]);

  const openTerminal = useCallback(
    (fromGroupId: string, opts: { here?: boolean; initialInput?: string } = {}) => {
      if (!canUseTerminal || !wsCwd) return;
      const id = addTerminal(terminalKey, wsMachineId ?? 'local', wsCwd, opts.initialInput);
      const ref: TabRef = { kind: 'terminal', terminalId: id };
      update((l) => (opts.here ? openInGroup(l, ref, fromGroupId) : openLayoutBeside(l, ref, fromGroupId)));
      focusTerminal(terminalKey, id);
    },
    [canUseTerminal, wsCwd, addTerminal, terminalKey, wsMachineId, update, focusTerminal],
  );

  const focusWorkspaceTerminal = useCallback(
    (terminalId: string) => focusTerminal(terminalKey, terminalId),
    [focusTerminal, terminalKey],
  );

  // ── Opening and closing ───────────────────────────────────────────────────
  const openBeside = useCallback(
    (ref: TabRef, fromGroupId: string, opts?: OpenOptions) => {
      update((l) => openLayoutBeside(l, ref, fromGroupId, opts));
    },
    [update],
  );
  const openHere = useCallback(
    (ref: TabRef, groupId: string, opts?: OpenOptions) => {
      update((l) => openTab(l, ref, { ...opts, groupId }));
    },
    [update],
  );
  const side = isAgentWorkspace(identity);
  const newChat = useCallback<WorkspaceApi['newChat']>(
    (fromGroupId, { here = false } = {}) => update((l) => openNewChat(l, fromGroupId, { here, side })),
    [update, side],
  );
  const [reveal, setReveal] = useState<RevealRequest | null>(null);
  const openFileAt = useCallback(
    (path: string, line: number | undefined, fromGroupId: string) => {
      const ref: TabRef = { kind: 'file', path, mode: 'edit' };
      update((l) => openLayoutBeside(l, ref, fromGroupId));
      setReveal(line ? { tabKey: tabKey(ref), line, nonce: Date.now() } : null);
    },
    [update],
  );
  const clearReveal = useCallback(() => setReveal(null), []);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const canUseBrowser = identity.hasFolder && input.isOwner && getDesktopBrowserBridge() !== null;
  const newBrowser = useCallback<WorkspaceApi['newBrowser']>(
    (fromGroupId, { here = false, url, background = false } = {}) => {
      if (!canUseBrowser) return;
      const browserId = newId('b');
      const ref: TabRef = { kind: 'browser', browserId };
      if (url) openPage(browserId, url);
      update((l) => {
        const inView = findGroup(l.root, fromGroupId)?.activeTabId;
        const next = here ? openInGroup(l, ref, fromGroupId) : openLayoutBeside(l, ref, fromGroupId);
        return background && inView ? activateTab(next, inView) : next;
      });
      if (!url) focusPage(browserId);
    },
    [canUseBrowser, update],
  );
  const openWebPage = useCallback(
    (url: string, fromGroupId: string) => {
      if (!canUseBrowser) return false;
      const tabs = allGroups(layoutRef.current.root).flatMap((g) => g.tabs);
      for (const { ref } of tabs) {
        if (ref.kind !== 'browser' || !takesLinkTo(ref.browserId, url)) continue;
        openPage(ref.browserId, url);
        update((l) => openLayoutBeside(l, ref, fromGroupId));
        return true;
      }
      newBrowser(fromGroupId, { url });
      return true;
    },
    [canUseBrowser, newBrowser, update],
  );
  useEffect(
    () => onOpenUrlRequest((url) => openWebPage(url, layoutRef.current.focusedGroupId)),
    [openWebPage],
  );

  const closeTabNow = useCallback(
    (tabId: string) => {
      const hit = findTabById(layoutRef.current.root, tabId);
      // Closing a terminal's tab ends its shell; closing a new chat drops
      // what was written in it.
      if (hit?.tab.ref.kind === 'terminal') closeTerminal(terminalKey, hit.tab.ref.terminalId);
      if (hit?.tab.ref.kind === 'browser') closePage(hit.tab.ref.browserId);
      if (hit?.tab.ref.kind === 'new-chat') {
        const draftKey = newChatDraftKey(hit.tab.ref.draftId);
        clearPromptDraft(draftKey);
        clearAnnotationHandoff(draftKey);
      }
      update((l) => closeLayoutTab(l, tabId));
    },
    [closeTerminal, terminalKey, update],
  );
  const [unsavedClose, setUnsavedClose] = useState<{ tabId: string; path: string } | null>(null);
  const closeTab = useCallback(
    (tabId: string) => {
      const ref = findTabById(layoutRef.current.root, tabId)?.tab.ref;
      if (
        ref?.kind === 'file' &&
        filesStore?.getSnapshot().buffers.get(ref.path)?.dirty &&
        filesStore.heldOnlyBy(ref.path, fileHolder(tabId))
      ) {
        setUnsavedClose({ tabId, path: ref.path });
        return;
      }
      closeTabNow(tabId);
    },
    [filesStore, closeTabNow],
  );
  const saveAndClose = useCallback(
    async (tabId: string, path: string) => {
      if (!filesStore) return;
      await filesStore.save(path);
      if (filesStore.getSnapshot().buffers.get(path)?.dirty === false) {
        closeTabNow(tabId);
        return;
      }
      // The tab stays, showing why (changed on disk, or the write failed).
      update((l) => activateTab(l, tabId));
      toast.error(`Couldn't save ${basename(path)}`);
    },
    [filesStore, closeTabNow, update],
  );
  const discardAndClose = useCallback(
    (tabId: string, path: string) => {
      filesStore?.discardDraft(path);
      closeTabNow(tabId);
    },
    [filesStore, closeTabNow],
  );

  // ── File finder (⌘P) ──────────────────────────────────────────────────────
  const [fileSearchOpen, setFileSearchOpen] = useState(false);
  const canSearchFiles = identity.hasFolder && input.machineOnline;
  const openFileSearch = useCallback(() => {
    if (canSearchFiles) setFileSearchOpen((v) => !v);
  }, [canSearchFiles]);

  const { agentProfileId = null, isOwner, chats, projectId, sideShown, toggleSide, startTaskSession } = input;
  const api = useMemo<WorkspaceApi>(
    () => ({
      identity,
      instanceId,
      isOwner,
      chats,
      agentProfileId,
      projectId,
      layout,
      update,
      sideShown,
      toggleSide,
      newChat,
      startTaskSession,
      openBeside,
      openHere,
      openFileAt,
      closeTab,
      reveal,
      clearReveal,
      files: files.store,
      filesSnapshot: files.snapshot,
      tree: { expanded, toggleDir, revealDir, collapseAll, focused, focusDir },
      git,
      commits,
      gitRepo,
      refreshGit,
      changedStatus,
      changedDirs,
      partlyStagedPaths,
      dirtyPaths,
      refreshAll,
      canUseTerminal,
      terminalKey,
      newTerminal: openTerminal,
      focusTerminal: focusWorkspaceTerminal,
      canUseBrowser,
      newBrowser,
      openWebPage,
      reportAgentWorking,
      openFileSearch,
    }),
    [
      identity,
      instanceId,
      isOwner,
      chats,
      agentProfileId,
      projectId,
      layout,
      update,
      sideShown,
      toggleSide,
      newChat,
      startTaskSession,
      openBeside,
      openHere,
      openFileAt,
      closeTab,
      reveal,
      clearReveal,
      files.store,
      files.snapshot,
      expanded,
      toggleDir,
      revealDir,
      collapseAll,
      focused,
      focusDir,
      git,
      commits,
      gitRepo,
      refreshGit,
      changedStatus,
      changedDirs,
      partlyStagedPaths,
      dirtyPaths,
      refreshAll,
      canUseTerminal,
      terminalKey,
      openTerminal,
      focusWorkspaceTerminal,
      canUseBrowser,
      newBrowser,
      openWebPage,
      reportAgentWorking,
      openFileSearch,
    ],
  );

  useWorkspaceShortcuts(api);

  const dialogs = (
    <>
      {identity.hasFolder && (
        <FileSearchPalette
          open={fileSearchOpen}
          onOpenChange={setFileSearchOpen}
          machineId={wsMachineId}
          projectPath={wsCwd ?? undefined}
          onOpenFile={(path) => openFileAt(path, undefined, layout.focusedGroupId)}
        />
      )}
      {unsavedClose && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setUnsavedClose(null);
          }}
          title={`Save changes to ${basename(unsavedClose.path)}?`}
          description="Your changes will be lost if you don't save them."
          confirmLabel="Save"
          destructive={false}
          onConfirm={() => void saveAndClose(unsavedClose.tabId, unsavedClose.path)}
          alternative={{
            label: "Don't save",
            onSelect: () => discardAndClose(unsavedClose.tabId, unsavedClose.path),
          }}
        />
      )}
    </>
  );

  return { api, openTerminal, dialogs };
}
