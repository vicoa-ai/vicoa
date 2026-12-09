'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  defaultLayout,
  ensureChat,
  findTabByKey,
  pruneTabs,
  tabKey,
  type TabRef,
  type WorkspaceLayout,
} from '@/lib/workspace/layout';
import { loadLayout, saveLayout } from '@/lib/workspace/persist';
import type { WorkspaceIdentity } from '@/lib/workspace/workspace-key';

interface State {
  /** The workspace the layout belongs to; null while the session's folder is
   *  not known yet (the layout is then a throwaway single chat). */
  key: string | null;
  instanceId: string;
  layout: WorkspaceLayout;
}

/** What a workspace without a folder can show: chats, tasks, automations. */
function allowedWithoutFolder(ref: TabRef): boolean {
  return ref.kind === 'chat' || ref.kind === 'task' || ref.kind === 'automation';
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null; // Storage blocked: layouts just don't persist.
  }
}

function load(identity: WorkspaceIdentity | null, instanceId: string): WorkspaceLayout {
  const store = storage();
  const saved = identity && store ? loadLayout(store, identity.key) : null;
  let layout = saved ?? defaultLayout(instanceId);
  if (identity && !identity.hasFolder) layout = pruneTabs(layout, allowedWithoutFolder);
  // One chat per workspace for now: the session the URL names takes the place
  // of whichever chat the saved layout had.
  return ensureChat(layout, instanceId, 'replace');
}

/**
 * The layout of the workspace `identity` names, loaded from this device when
 * the workspace changes and saved on every change. The session the URL names
 * is always open and focused: arriving on another session of the same
 * workspace shows it in the chat's place, with the rest of the layout kept.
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
  } else if (
    state.instanceId !== instanceId ||
    !findTabByKey(state.layout.root, tabKey({ kind: 'chat', instanceId }))
  ) {
    current = { ...state, instanceId, layout: ensureChat(state.layout, instanceId, 'replace') };
    setState(current);
  }

  useEffect(() => {
    if (current.key === null) return;
    const store = storage();
    if (store) saveLayout(store, current.key, current.layout);
  }, [current.key, current.layout]);

  const update = useCallback((change: (layout: WorkspaceLayout) => WorkspaceLayout) => {
    setState((prev) => {
      const next = change(prev.layout);
      return next === prev.layout ? prev : { ...prev, layout: next };
    });
  }, []);

  return { key: current.key, layout: current.layout, update };
}
