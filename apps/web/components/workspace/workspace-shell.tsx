'use client';

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useWorktreeSetupHandoff } from '@/components/files-git-panel/use-worktree-setup-handoff';
import { WorktreeSetupConfirmDialog } from '@/components/files-git-panel/worktree-setup-confirm-dialog';
import { AGENT_PANEL, PANEL_PARAM, agentOfFolder } from '@/lib/agent-chat-paths';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { useMessageStoreEntry } from '@/lib/hooks/use-message-store-entry';
import { useSessionLiveness } from '@/lib/hooks/use-session-liveness';
import { useAgentProfiles } from '@/lib/use-agent-profiles';
import {
  activeTab,
  allGroups,
  chatInstanceIds,
  closeTab as closeLayoutTab,
  findGroup,
  openBeside,
  openNewChat,
  showsChat,
  shownSessionIds,
  sideVisible,
  takeChatPlace,
  toggleSide,
} from '@/lib/workspace/layout';
import { onSessionGone, onWorkspaceFolderGone } from '@/lib/workspace/session-signals';
import { workspaceFor, type WorkspaceIdentity } from '@/lib/workspace/workspace-key';
import { ChatGoneWatcher } from './chat-gone-watcher';
import { LayoutView } from './layout-view';
import { useWorkspaceApi } from './use-workspace-api';
import { useWorkspaceLayout } from './use-workspace-layout';
import { WorkspaceProvider } from './workspace-context';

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
  // Before the session's folder is known there is nothing to lay out but its
  // chat (which is what loads it): a chat-only stand-in until then.
  const shownIdentity = useMemo(
    () => identity ?? workspaceFor({ instanceId, machineId: null, cwd: null, homeDir: null, isOwner: true }),
    [identity, instanceId],
  );
  const liveState = useSessionLiveness(detail);
  const projectId = detail?.project_id ?? listed?.project_id ?? null;
  const sideShown = sideVisible(layout);
  const { profiles } = useAgentProfiles();
  const agentId = agentOfFolder(profiles, shownIdentity.cwd, shownIdentity.homeDir)?.id ?? null;
  const toggle = useCallback(
    () => update((l) => toggleSide(l, agentId ? { kind: 'agent', agentProfileId: agentId } : undefined)),
    [agentId, update],
  );
  // A session started from a task opens as a new chat beside where it was
  // asked, the task picked.
  const startTaskSession = useCallback(
    (taskId: string, subtaskIds: string[], fromGroupId: string) =>
      update((l) => openNewChat(l, fromGroupId, { taskId, subtaskIds })),
    [update],
  );
  const { api, openTerminal, dialogs } = useWorkspaceApi({
    identity: shownIdentity,
    key,
    instanceId,
    isOwner,
    chats: true,
    projectId,
    layout,
    update,
    sideShown,
    toggleSide: toggle,
    startTaskSession,
    machineOnline: liveState !== 'machine_offline',
  });

  // ── Chats: the URL names the focused one ─────────────────────────────────
  // Focusing another chat tab (a click, Ctrl+Tab, closing the one in view)
  // moves the URL to it without stacking history, so a reload, the sidebar's
  // highlight and a shared link all agree with what is on screen. The URL
  // arriving on a session is the other direction (useWorkspaceLayout).
  const router = useRouter();
  const asksForAgent = useSearchParams().get(PANEL_PARAM) === AGENT_PANEL;
  useEffect(() => {
    if (!asksForAgent || !agentId || !identity) return;
    update((l) => openBeside(l, { kind: 'agent', agentProfileId: agentId }, l.focusedGroupId));
    router.replace(`/dashboard/sessions/${encodeURIComponent(instanceId)}`, { scroll: false });
  }, [asksForAgent, agentId, identity, instanceId, router, update]);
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

  // The chats stay until the next page is up, though their sessions are
  // archived meanwhile: the emptied workspace must not flash.
  const leavingRef = useRef<string | null>(null);
  useEffect(() => {
    if (!identity) return;
    return onWorkspaceFolderGone(identity.key, (href) => {
      leavingRef.current = instanceId;
      router.replace(href);
    });
  }, [identity, instanceId, router]);

  // Archiving or deleting a session closes its tab; the session itself was
  // already dealt with.
  const closeChatsOf = useCallback(
    (sessionId: string) => {
      if (leavingRef.current === instanceId) return;
      update((l) => {
        let next = l;
        for (const group of allGroups(l.root)) {
          for (const tab of group.tabs) {
            if (showsChat(tab.ref) && tab.ref.instanceId === sessionId) next = closeLayoutTab(next, tab.id);
          }
        }
        return next;
      });
    },
    [update, instanceId],
  );
  useEffect(() => onSessionGone(closeChatsOf), [closeChatsOf]);
  const replaceChat = useCallback(
    (replacedId: string, newId: string) => update((l) => takeChatPlace(l, replacedId, newId)),
    [update],
  );
  const sessionIds = useMemo(() => shownSessionIds(layout.root), [layout.root]);

  // ── Worktree setup a new session handed over ─────────────────────────────
  const focusedGroupRef = useRef(layout.focusedGroupId);
  focusedGroupRef.current = layout.focusedGroupId;
  const runSetupInTerminal = useCallback(
    (input: string) => openTerminal(focusedGroupRef.current, { initialInput: input }),
    [openTerminal],
  );
  const worktreeSetup = useWorktreeSetupHandoff({
    instanceId,
    machineId: shownIdentity.machineId ?? 'local',
    cwd: shownIdentity.hasFolder ? shownIdentity.cwd : null,
    runInTerminal: api.canUseTerminal ? runSetupInTerminal : null,
  });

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

  return (
    <WorkspaceProvider value={api}>
      <div className="flex h-full min-h-0 w-full">
        <LayoutView />
      </div>
      {sessionIds.map((id) => (
        <ChatGoneWatcher key={id} instanceId={id} onGone={closeChatsOf} onReplaced={replaceChat} />
      ))}
      {dialogs}
      <WorktreeSetupConfirmDialog
        pending={worktreeSetup.pending}
        onCancel={worktreeSetup.cancel}
        onConfirm={() => void worktreeSetup.confirm()}
      />
    </WorkspaceProvider>
  );
}
