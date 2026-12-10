'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FileSearchPalette } from '@/components/dashboard/file-search-palette';
import { useDesktopWindows } from '@/components/desktop/window-chrome';
import { useCommits } from '@/components/files-git-panel/use-commits';
import { useGitTab } from '@/components/files-git-panel/use-git-tab';
import { useWorkspaceFiles } from '@/components/files-git-panel/use-workspace-files';
import { useWorktreeSetupHandoff } from '@/components/files-git-panel/use-worktree-setup-handoff';
import { WorktreeSetupConfirmDialog } from '@/components/files-git-panel/worktree-setup-confirm-dialog';
import { ancestorPaths } from '@/components/files-git-panel/tree';
import { useTerminalSessions } from '@/components/terminal-pane/terminal-sessions';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { useMessageStoreEntry } from '@/lib/hooks/use-message-store-entry';
import { useSessionLiveness } from '@/lib/hooks/use-session-liveness';
import { clearPromptDraft, newChatDraftKey } from '@/lib/new-session-draft';
import { getDesktopConfig } from '@/lib/runtime-config';
import {
  activeTab,
  allGroups,
  chatInstanceIds,
  closeTab as closeLayoutTab,
  findGroup,
  findTabById,
  isSideGroup,
  openBeside as openLayoutBeside,
  openInGroup,
  openTab,
  pruneTabs,
  tabKey,
  type TabRef,
} from '@/lib/workspace/layout';
import { treeStorageKey } from '@/lib/workspace/persist';
import { onSessionGone } from '@/lib/workspace/session-signals';
import { workspaceFor, type WorkspaceIdentity } from '@/lib/workspace/workspace-key';
import { ChatGoneWatcher } from './chat-gone-watcher';
import { LayoutView } from './layout-view';
import { useWorkspaceLayout } from './use-workspace-layout';
import { useWorkspaceShortcuts } from './use-workspace-shortcuts';
import {
  WorkspaceProvider,
  type OpenOptions,
  type RevealRequest,
  type WorkspaceApi,
} from './workspace-context';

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

/**
 * The session page as a workspace: the chat and everything opened beside it
 * (Changes, Files, open files and diffs, terminals, tasks, automations) as
 * tabs in groups. Mounted by `sessions/layout.tsx`, above the `[instanceId]`
 * segment, so switching sessions keeps it (and what it holds) alive.
 */
export function WorkspaceShell({ instanceId }: { instanceId: string }) {
  const { recentInstances } = useAgentDashboard();
  const entry = useMessageStoreEntry(instanceId);
  const detail = entry?.instance ?? null;
  const listed = useMemo(
    () => recentInstances.find((row) => row.id === instanceId) ?? null,
    [recentInstances, instanceId],
  );

  // The workspace comes from the session's machine and folder, read off the
  // sidebar's row at once when it has one, else off the chat's own load.
  const known = detail !== null || listed !== null;
  const machineId = detail?.machine_id ?? listed?.machine_id ?? null;
  const rawCwd = detail?.project ?? listed?.project ?? null;
  const homeDir = detail?.home_dir ?? listed?.home_dir ?? null;
  // Someone else's session reads the owner's machine: chat only. An absent
  // flag (an older backend) reads as the owner; a list row carries `owner`
  // only for someone else's session.
  const isOwner = detail ? detail.is_owner !== false : listed ? !listed.owner : true;
  const ownIdentity = useMemo(
    () => (known ? workspaceFor({ instanceId, machineId, cwd: rawCwd, homeDir, isOwner }) : null),
    [known, instanceId, machineId, rawCwd, homeDir, isOwner],
  );
  // A chat tab focused in this workspace is in this workspace, whether or not
  // its session has loaded yet: keep the workspace rather than dropping to a
  // stand-in until it does.
  const lastRef = useRef<{ identity: WorkspaceIdentity; chats: ReadonlySet<string> } | null>(null);
  const last = lastRef.current;
  const identity = ownIdentity ?? (last && last.chats.has(instanceId) ? last.identity : null);
  const { key, layout, update } = useWorkspaceLayout(identity, instanceId);
  useEffect(() => {
    if (identity) lastRef.current = { identity, chats: new Set(chatInstanceIds(layout.root)) };
  }, [identity, layout.root]);
  const wsMachineId = identity?.machineId ?? null;
  const wsCwd = identity?.cwd ?? null;

  // ── Files, Changes, history ───────────────────────────────────────────────
  // Git status is read only while something shows it (Changes, Files, a file
  // tab), not on every session visit.
  const needsGit = useMemo(
    () =>
      allGroups(layout.root).some((g) =>
        g.tabs.some((t) => t.ref.kind === 'changes' || t.ref.kind === 'files' || t.ref.kind === 'file'),
      ),
    [layout.root],
  );
  const files = useWorkspaceFiles(wsMachineId, wsCwd);
  const git = useGitTab({ machineId: needsGit ? wsMachineId : null, cwd: needsGit ? wsCwd : null });
  const commits = useCommits({ machineId: needsGit ? wsMachineId : null, cwd: needsGit ? wsCwd : null });

  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    setExpanded(key ? readExpanded(key) : new Set());
  }, [key]);
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const filesStore = files.store;
  const toggleDir = useCallback(
    (path: string) => {
      setExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(path)) next.delete(path);
        else {
          next.add(path);
          void filesStore?.fetchListing(path);
        }
        if (key) writeExpanded(key, next);
        return next;
      });
    },
    [filesStore, key],
  );
  const revealDir = useCallback(
    (dirPath: string) => {
      const prefixes = ancestorPaths(dirPath);
      if (prefixes.length === 0) return;
      setExpanded((prev) => {
        const next = new Set(prev);
        for (const p of prefixes) next.add(p);
        if (key) writeExpanded(key, next);
        return next;
      });
      for (const p of prefixes) {
        if (!Array.isArray(filesStore?.getSnapshot().listings.get(p))) void filesStore?.fetchListing(p);
      }
    },
    [filesStore, key],
  );

  const { changedStatus, changedDirs, stagedPaths } = useMemo(() => {
    const statusMap = new Map<string, string>();
    const dirs = new Set<string>();
    const staged = new Set<string>();
    const s = git.status;
    if (s) {
      for (const list of [s.staged, s.unstaged, s.untracked]) {
        for (const e of list) {
          if (e.path.endsWith('/')) continue;
          if (!statusMap.has(e.path)) statusMap.set(e.path, e.status);
          const slash = e.path.lastIndexOf('/');
          if (slash > 0) for (const dir of ancestorPaths(e.path.slice(0, slash))) dirs.add(dir);
        }
      }
      for (const e of s.staged) staged.add(e.path);
    }
    return { changedStatus: statusMap, changedDirs: dirs, stagedPaths: staged };
  }, [git.status]);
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
        next.set(`ws-${tab.id}`, { path: tab.ref.path, shown });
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
      if (store.getSnapshot().listings.has('')) void store.fetchListing('');
      for (const path of expandedRef.current) void store.fetchListing(path);
      // A file mid-edit is never refetched: that would drop the unsaved buffer
      // (the poll keeps editing buffers fresh without that).
      for (const { path, shown } of heldRef.current.values()) {
        if (!shown) continue;
        if (!store.getSnapshot().buffers.get(path)?.editing) void store.reload(path);
      }
    }
    git.refresh();
    commits.refresh();
  }, [filesStore, git, commits]);
  const refreshAllRef = useRef(refreshAll);
  refreshAllRef.current = refreshAll;
  const needsGitRef = useRef(needsGit);
  needsGitRef.current = needsGit;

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
  const canUseTerminal = !!identity?.hasFolder && (desktop || wsMachineId !== null) && !isWindows;
  const terminalKey = `ws:${key ?? `pending:${instanceId}`}`;
  const {
    sessions: terminalSessions,
    addTerminal,
    closeTerminal,
    focusTerminal,
  } = useTerminalSessions();
  const terminalSessionsRef = useRef(terminalSessions);
  terminalSessionsRef.current = terminalSessions;
  // Terminals don't outlive the app run yet: a saved layout's terminal tabs
  // whose shells are gone close when the workspace loads.
  useEffect(() => {
    const live = new Set((terminalSessionsRef.current[terminalKey]?.terminals ?? []).map((t) => t.id));
    update((l) => pruneTabs(l, (ref) => ref.kind !== 'terminal' || live.has(ref.terminalId)));
  }, [terminalKey, update]);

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
  const closeTab = useCallback(
    (tabId: string) => {
      const hit = findTabById(layoutRef.current.root, tabId);
      // Closing a terminal's tab ends its shell; closing a new chat drops
      // what was written in it.
      if (hit?.tab.ref.kind === 'terminal') closeTerminal(terminalKey, hit.tab.ref.terminalId);
      if (hit?.tab.ref.kind === 'new-chat') clearPromptDraft(newChatDraftKey(hit.tab.ref.draftId));
      update((l) => closeLayoutTab(l, tabId));
    },
    [closeTerminal, terminalKey, update],
  );

  // ── Chats: the URL names the focused one ─────────────────────────────────
  // Focusing another chat tab (a click, Ctrl+Tab, closing the one in view)
  // moves the URL to it without stacking history, so a reload, the sidebar's
  // highlight and a shared link all agree with what is on screen. The URL
  // arriving on a session is the other direction (useWorkspaceLayout).
  const router = useRouter();
  const focusedChatId = useMemo(() => {
    const group = findGroup(layout.root, layout.focusedGroupId);
    const tab = group ? activeTab(group) : null;
    return tab?.ref.kind === 'chat' ? tab.ref.instanceId : null;
  }, [layout.root, layout.focusedGroupId]);
  const replacingRef = useRef<string | null>(null);
  useEffect(() => {
    if (!focusedChatId || focusedChatId === instanceId) {
      replacingRef.current = null;
      return;
    }
    if (replacingRef.current === focusedChatId) return;
    replacingRef.current = focusedChatId;
    router.replace(`/dashboard/sessions/${encodeURIComponent(focusedChatId)}`, { scroll: false });
  }, [focusedChatId, instanceId, router]);

  // Archiving or deleting a session closes its tab; the session itself was
  // already dealt with.
  const closeChatsOf = useCallback(
    (sessionId: string) => {
      update((l) => {
        let next = l;
        for (const group of allGroups(l.root)) {
          for (const tab of group.tabs) {
            if (tab.ref.kind === 'chat' && tab.ref.instanceId === sessionId) next = closeLayoutTab(next, tab.id);
          }
        }
        return next;
      });
    },
    [update],
  );
  useEffect(() => onSessionGone(closeChatsOf), [closeChatsOf]);
  const chatIds = useMemo(() => chatInstanceIds(layout.root), [layout.root]);

  // ── Worktree setup a new session handed over ─────────────────────────────
  const focusedGroupRef = useRef(layout.focusedGroupId);
  focusedGroupRef.current = layout.focusedGroupId;
  const runSetupInTerminal = useCallback(
    (input: string) => openTerminal(focusedGroupRef.current, { initialInput: input }),
    [openTerminal],
  );
  const worktreeSetup = useWorktreeSetupHandoff({
    instanceId,
    machineId: wsMachineId ?? 'local',
    cwd: identity?.hasFolder ? wsCwd : null,
    runInTerminal: canUseTerminal ? runSetupInTerminal : null,
  });

  // ── File finder (⌘P) ──────────────────────────────────────────────────────
  const [fileSearchOpen, setFileSearchOpen] = useState(false);
  const liveState = useSessionLiveness(detail);
  const canSearchFiles = !!identity?.hasFolder && liveState !== 'machine_offline';
  const openFileSearch = useCallback(() => {
    if (canSearchFiles) setFileSearchOpen((v) => !v);
  }, [canSearchFiles]);

  // Kill the window's elastic bounce while a session is open (Safari ignores
  // overscroll-behavior on inner scrollers and bounces the window instead).
  useEffect(() => {
    const html = document.documentElement;
    const { body } = document;
    const prevHtml = html.style.overscrollBehavior;
    const prevBody = body.style.overscrollBehavior;
    html.style.overscrollBehavior = 'none';
    body.style.overscrollBehavior = 'none';
    return () => {
      html.style.overscrollBehavior = prevHtml;
      body.style.overscrollBehavior = prevBody;
    };
  }, []);

  // Before the session's folder is known there is nothing to lay out but its
  // chat (which is what loads it): a chat-only stand-in until then.
  const shownIdentity = useMemo(
    () => identity ?? workspaceFor({ instanceId, machineId: null, cwd: null, homeDir: null, isOwner: true }),
    [identity, instanceId],
  );
  const api = useMemo<WorkspaceApi>(
    () => ({
      identity: shownIdentity,
      instanceId,
      isOwner,
      layout,
      update,
      openBeside,
      openHere,
      openFileAt,
      closeTab,
      reveal,
      clearReveal,
      files: files.store,
      filesSnapshot: files.snapshot,
      tree: { expanded, toggleDir, revealDir },
      git,
      commits,
      changedStatus,
      changedDirs,
      stagedPaths,
      dirtyPaths,
      refreshAll,
      canUseTerminal,
      terminalKey,
      newTerminal: openTerminal,
      focusTerminal: focusWorkspaceTerminal,
      reportAgentWorking,
      openFileSearch,
    }),
    [
      shownIdentity,
      instanceId,
      isOwner,
      layout,
      update,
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
      git,
      commits,
      changedStatus,
      changedDirs,
      stagedPaths,
      dirtyPaths,
      refreshAll,
      canUseTerminal,
      terminalKey,
      openTerminal,
      focusWorkspaceTerminal,
      reportAgentWorking,
      openFileSearch,
    ],
  );

  useWorkspaceShortcuts(api);

  const fromGroupId = layout.focusedGroupId;
  return (
    <WorkspaceProvider value={api}>
      <div className="flex h-full min-h-0 w-full">
        <LayoutView />
      </div>
      {chatIds.map((id) => (
        <ChatGoneWatcher key={id} instanceId={id} onGone={closeChatsOf} />
      ))}
      {identity?.hasFolder && (
        <FileSearchPalette
          open={fileSearchOpen}
          onOpenChange={setFileSearchOpen}
          machineId={wsMachineId}
          projectPath={wsCwd ?? undefined}
          onOpenFile={(path) => openFileAt(path, undefined, fromGroupId)}
        />
      )}
      <WorktreeSetupConfirmDialog
        pending={worktreeSetup.pending}
        onCancel={worktreeSetup.cancel}
        onConfirm={() => void worktreeSetup.confirm()}
      />
    </WorkspaceProvider>
  );
}
