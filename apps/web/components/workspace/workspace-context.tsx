'use client';

import { createContext, useContext } from 'react';
import type { UseGitTabApi } from '@/components/files-git-panel/use-git-tab';
import type { useCommits } from '@/components/files-git-panel/use-commits';
import type { WorkspaceFiles, WorkspaceFilesSnapshot } from '@/components/files-git-panel/workspace-files';
import type { TabRef, WorkspaceLayout } from '@/lib/workspace/layout';
import type { WorkspaceIdentity } from '@/lib/workspace/workspace-key';
import type { WorkspaceRepo } from './use-workspace-git';

/** The Files tree's state, one per workspace (two chats in a worktree see the
 *  same folders open). */
export interface WorkspaceTree {
  expanded: ReadonlySet<string>;
  toggleDir: (path: string) => void;
  revealDir: (dirPath: string) => void;
  collapseAll: () => void;
  /** The folder a link in the chat last pointed at: the tree scrolls to it
   *  and marks it for a moment. `nonce` repeats it for the same folder. */
  focused: FocusedDir | null;
  /** Expand down to `dirPath` and point the tree at it. */
  focusDir: (dirPath: string) => void;
}

/** A folder the tree was asked to show, and when (a Files tab opened later
 *  doesn't scroll back to it). */
export interface FocusedDir {
  path: string;
  nonce: number;
  at: number;
}

/** Where a file opened from a link should scroll to, once. */
export interface RevealRequest {
  tabKey: string;
  line: number;
  nonce: number;
}

export interface OpenOptions {
  /** A single click in the Changes list or the Files tree. */
  preview?: boolean;
}

/** Everything a tab in a workspace can reach. Provided by `WorkspaceShell`. */
export interface WorkspaceApi {
  identity: WorkspaceIdentity;
  /** The session the URL names. */
  instanceId: string;
  isOwner: boolean;
  /** New chats open here; on the new-session page the composer is the new chat. */
  chats: boolean;
  /** The agent whose page this is, before its chat has a folder to tell it by. */
  agentProfileId: string | null;
  /** The project the workspace's tasks are listed from; null lists them all. */
  projectId: string | null;
  layout: WorkspaceLayout;
  update: (change: (layout: WorkspaceLayout) => WorkspaceLayout) => void;
  /** The side panel is on screen, and showing or putting it away. */
  sideShown: boolean;
  toggleSide: () => void;
  /** A new chat to write, where chats go, or with `here` in the group itself.
   *  In an agent's own folder it opens beside the agent's chat, which keeps the
   *  middle to itself. */
  newChat: (fromGroupId: string, opts?: { here?: boolean }) => void;
  /** "Start session" on a task: a new chat with the task (and the sub-tasks
   *  chosen to ride along) picked, from the group it was asked in. */
  startTaskSession: (taskId: string, subtaskIds: string[], fromGroupId: string) => void;
  /** Open beside `fromGroupId` (the one path every link takes). */
  openBeside: (ref: TabRef, fromGroupId: string, opts?: OpenOptions) => void;
  /** Open in `groupId` itself (the Changes list, the Files tree). */
  openHere: (ref: TabRef, groupId: string, opts?: OpenOptions) => void;
  /** A file link with a line: open the file beside and scroll there. */
  openFileAt: (path: string, line: number | undefined, fromGroupId: string) => void;
  closeTab: (tabId: string) => void;
  reveal: RevealRequest | null;
  clearReveal: () => void;
  files: WorkspaceFiles | null;
  filesSnapshot: WorkspaceFilesSnapshot;
  tree: WorkspaceTree;
  git: UseGitTabApi;
  commits: ReturnType<typeof useCommits>;
  /** The repository `git` and `commits` are about, and its branch view. */
  gitRepo: WorkspaceRepo;
  refreshGit: () => void;
  /** Working-tree status letter per changed path. */
  changedStatus: ReadonlyMap<string, string>;
  /** Folders holding a change (tinted in the tree). */
  changedDirs: ReadonlySet<string>;
  /** Paths changed again since they were staged: their diff can leave out what
   *  is staged. */
  partlyStagedPaths: ReadonlySet<string>;
  /** Open files with unsaved edits. */
  dirtyPaths: ReadonlySet<string>;
  /** Re-read the tree, the Changes view and the history. */
  refreshAll: () => void;
  /** Terminals are offered here (desktop, or a machine to reach; never on
   *  Windows desktop). */
  canUseTerminal: boolean;
  /** The key this workspace's terminals live under in the terminal provider. */
  terminalKey: string;
  /** Open a new terminal tab beside `fromGroupId` (or in it, for a side
   *  group), or with `here`, in that group itself (its + menu). */
  newTerminal: (fromGroupId: string, opts?: { here?: boolean }) => void;
  /** Put the caret in a terminal tab's shell. */
  focusTerminal: (terminalId: string) => void;
  canUseBrowser: boolean;
  /** Open a new browser tab where `newTerminal` would, at `url` or blank with
   *  the caret in its address bar. In the `background` the tab in view stays. */
  newBrowser: (fromGroupId: string, opts?: { here?: boolean; url?: string; background?: boolean }) => void;
  /** Open a link's page in the browser tab that already has it (for a local
   *  server's, any tab showing that server), else in a new one. False when
   *  there are none here. */
  openWebPage: (url: string, fromGroupId: string) => boolean;
  /** A chat reports its agent starting or ending a turn; the end of a turn
   *  refreshes Files and Changes. */
  reportAgentWorking: (instanceId: string, working: boolean) => void;
  /** Open the file finder (⌘P). */
  openFileSearch: () => void;
}

const WorkspaceContext = createContext<WorkspaceApi | null>(null);

export const WorkspaceProvider = WorkspaceContext.Provider;

export function useWorkspace(): WorkspaceApi {
  const api = useContext(WorkspaceContext);
  if (!api) throw new Error('useWorkspace must be used inside WorkspaceShell');
  return api;
}

/** The group a tab body is rendered in, so its links open beside it. */
const GroupIdContext = createContext<string>('');

export const GroupIdProvider = GroupIdContext.Provider;

export function useGroupId(): string {
  return useContext(GroupIdContext);
}

/** Something is drawn over this group's body (the side panel's overlay on a
 *  narrow window): a terminal in it takes its shell off screen, since the
 *  terminal layer would otherwise draw it on top. */
const BodyCoveredContext = createContext(false);

export const BodyCoveredProvider = BodyCoveredContext.Provider;

export function useBodyCovered(): boolean {
  return useContext(BodyCoveredContext);
}
