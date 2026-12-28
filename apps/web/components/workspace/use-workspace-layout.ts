'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  clearWorkspaceLayout,
  loadExpansion,
  loadFileTabs,
  loadPanelSessionView,
  loadPanelState,
} from '@/components/files-git-panel/panel-storage';
import { isAgentWorkspace } from '@/lib/agent-chat-paths';
import { loadPromptDraft, newChatDraftKey } from '@/lib/new-session-draft';
import {
  carrySidePanel,
  defaultLayout,
  ensureChat,
  pruneTabs,
  showNewChat,
  takeChatPlace,
  type TabRef,
  type WorkspaceLayout,
} from '@/lib/workspace/layout';
import { layoutFromLegacyPanel } from '@/lib/workspace/legacy-panel';
import { loadLayout, saveLayout, treeStorageKey } from '@/lib/workspace/persist';
import {
  arrived,
  arrivesInPlaceOf,
  arrivesWithNewChat,
  arrivesWithPanel,
  onNewChatRequest,
  onOpenSessionRequest,
} from '@/lib/workspace/session-signals';
import type { WorkspaceIdentity } from '@/lib/workspace/workspace-key';

interface State {
  /** The workspace the layout belongs to; null while the session's folder is
   *  not known yet (the layout is then a throwaway single chat). */
  key: string | null;
  instanceId: string;
  layout: WorkspaceLayout;
}

function allowedWithoutFolder(ref: TabRef): boolean {
  return (
    ref.kind === 'chat' ||
    ref.kind === 'session' ||
    ref.kind === 'tasks' ||
    ref.kind === 'task' ||
    ref.kind === 'automation' ||
    ref.kind === 'history' ||
    ref.kind === 'agent' ||
    ref.kind === 'local-session'
  );
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null; // Storage blocked: layouts just don't persist.
  }
}

/** What the session page's panel had open for this session, as a layout. */
function fromLegacyPanel(store: Storage, instanceId: string): WorkspaceLayout | null {
  const files = loadFileTabs(store, instanceId);
  return layoutFromLegacyPanel(instanceId, {
    open: loadPanelSessionView(store, instanceId).open,
    lastTab: loadPanelState(store).lastTab,
    openFiles: files.openFiles,
    activeFile: files.activeFile,
  });
}

function hasDraft(draftId: string): boolean {
  return loadPromptDraft(newChatDraftKey(draftId)) !== '';
}

function addNewChat(layout: WorkspaceLayout, identity: WorkspaceIdentity | null): WorkspaceLayout {
  return showNewChat(layout, hasDraft, { side: isAgentWorkspace(identity) });
}

function arriveOn(
  layout: WorkspaceLayout,
  instanceId: string,
  identity: WorkspaceIdentity | null,
): WorkspaceLayout {
  const replaced = arrivesInPlaceOf(instanceId);
  const withChat = ensureChat(replaced ? takeChatPlace(layout, replaced, instanceId) : layout, instanceId);
  const panel = arrivesWithPanel(instanceId);
  if (panel) return carrySidePanel(withChat, panel, () => true);
  return arrivesWithNewChat(instanceId) ? addNewChat(withChat, identity) : withChat;
}

function load(identity: WorkspaceIdentity | null, instanceId: string): WorkspaceLayout {
  const store = storage();
  const saved = identity && store ? loadLayout(store, identity.key) : null;
  // A workspace this device never laid out starts from the old panel's.
  const legacy = !saved && identity?.hasFolder && store ? fromLegacyPanel(store, instanceId) : null;
  let layout = saved ?? legacy ?? defaultLayout(instanceId);
  if (identity && !identity.hasFolder) layout = pruneTabs(layout, allowedWithoutFolder);
  return identity ? arriveOn(layout, instanceId, identity) : ensureChat(layout, instanceId);
}

/**
 * The layout of the workspace `identity` names, loaded from this device when
 * the workspace changes and saved on every change. Arriving on a session (the
 * URL names it) opens its chat as a tab, or focuses the tab it has: the chats
 * open in a workspace are the sessions visited in it, until their tabs close.
 */
export function useWorkspaceLayout(identity: WorkspaceIdentity | null, instanceId: string) {
  const key = identity?.key ?? null;
  const [state, setState] = useState<State>(() => ({
    key,
    instanceId,
    layout: load(identity, instanceId),
  }));

  // Adjusted during render, not in an effect, so a session switch never paints
  // a frame of the previous workspace's layout.
  let current = state;
  if (state.key !== key) {
    current = { key, instanceId, layout: load(identity, instanceId) };
    setState(current);
  } else if (state.instanceId !== instanceId) {
    // Only on arrival: closing the tab of the session the URL still names
    // must not bring it straight back.
    current = { ...state, instanceId, layout: arriveOn(state.layout, instanceId, identity) };
    setState(current);
  }

  useEffect(() => {
    if (current.key !== null) arrived();
  }, [current.key, current.instanceId]);

  useEffect(() => {
    if (current.key === null) return;
    const store = storage();
    if (store) saveLayout(store, current.key, current.layout);
  }, [current.key, current.layout]);

  // Once the workspace has a layout of its own, the old panel's keys for the
  // session are never read again: carry its open folders over to the Files
  // tree (when the tree has none yet) and drop them. Runs before the shell
  // reads the tree.
  useEffect(() => {
    if (current.key === null) return;
    const store = storage();
    if (!store) return;
    try {
      const folders = loadExpansion(store, current.instanceId);
      if (folders.size > 0 && store.getItem(treeStorageKey(current.key)) === null) {
        store.setItem(treeStorageKey(current.key), JSON.stringify([...folders]));
      }
      clearWorkspaceLayout(store, current.instanceId);
    } catch {
      // Storage full or blocked: the old keys stay, and are never read again.
    }
  }, [current.key, current.instanceId]);

  const update = useCallback((change: (layout: WorkspaceLayout) => WorkspaceLayout) => {
    setState((prev) => {
      const next = change(prev.layout);
      return next === prev.layout ? prev : { ...prev, layout: next };
    });
  }, []);

  // Asked for the session the URL already names (its sidebar row clicked
  // again): no navigation happens, so reopen or focus its tab here. A request
  // for another session is the URL's to deliver.
  const instanceIdRef = useRef(instanceId);
  instanceIdRef.current = instanceId;
  useEffect(
    () =>
      onOpenSessionRequest((id) => {
        if (id === instanceIdRef.current) update((layout) => ensureChat(layout, id));
      }),
    [update],
  );

  useEffect(
    () =>
      onNewChatRequest((workspaceKey) => {
        if (workspaceKey !== key) return false;
        update((layout) => addNewChat(layout, identity));
        return true;
      }),
    [key, identity, update],
  );

  return { key: current.key, layout: current.layout, update };
}
