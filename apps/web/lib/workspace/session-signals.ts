'use client';

import type { WorkspaceLayout } from './layout';
import { workspaceIsIn, type MachineFolder } from './workspace-key';

/**
 * What the rest of the app tells an open workspace about sessions, without
 * either side importing the other. The sidebar and the session operations
 * live outside the workspace (the dashboard shell), and say what happened
 * here; the workspace listens while it is mounted. Nothing listens when the
 * workspace layout is off, which makes every call here a no-op then.
 */

type Listener<T> = (value: T) => void;

function channel<T>() {
  const listeners = new Set<Listener<T>>();
  return {
    emit(value: T): void {
      for (const listener of listeners) listener(value);
    },
    listen(listener: Listener<T>): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const opened = channel<string>();
const gone = channel<string>();
const folderGone = channel<{ folder: MachineFolder; href: string }>();

/**
 * The user asked for this session (a sidebar row, say). The page's URL is how
 * a workspace normally learns which chat to show, but clicking the session the
 * URL already names changes nothing there; this still brings its tab back.
 */
export function requestOpenSession(instanceId: string): void {
  arrived();
  opened.emit(instanceId);
}

export function onOpenSessionRequest(listener: Listener<string>): () => void {
  return opened.listen(listener);
}

/** Returns whether it showed the new chat, which it does only for its own workspace. */
type NewChatHandler = (workspaceKey: string) => boolean;

const newChatHandlers = new Set<NewChatHandler>();
let arrivingWithNewChat: string | null = null;
let arrivingInPlaceOf: { instanceId: string; replacedId: string } | null = null;
let arrivingWithPanel: { instanceId: string; panel: WorkspaceLayout } | null = null;

/** Show a new chat in the workspace in view, if that is `workspaceKey`. False
 *  when it isn't: open it through one of its sessions, after
 *  {@link arriveWithNewChat}. */
export function requestNewChat(workspaceKey: string): boolean {
  return [...newChatHandlers].some((handle) => handle(workspaceKey));
}

export function onNewChatRequest(handler: NewChatHandler): () => void {
  newChatHandlers.add(handler);
  return () => {
    newChatHandlers.delete(handler);
  };
}

/** Call just before navigating to `instanceId`: its workspace then opens with a
 *  new chat in front. */
export function arriveWithNewChat(instanceId: string): void {
  arrivingWithNewChat = instanceId;
}

/** Only a read, as a render can run more than once: {@link arrived} ends it. */
export function arrivesWithNewChat(instanceId: string): boolean {
  return arrivingWithNewChat === instanceId;
}

/** Call just before navigating to `instanceId`, a chat that took the place of
 *  `replacedId`: it then has that one's tab. */
export function arriveInPlaceOf(instanceId: string, replacedId: string): void {
  arrivingInPlaceOf = { instanceId, replacedId };
}

/** Only a read, like {@link arrivesWithNewChat}. */
export function arrivesInPlaceOf(instanceId: string): string | null {
  return arrivingInPlaceOf?.instanceId === instanceId ? arrivingInPlaceOf.replacedId : null;
}

/** Call just before navigating to `instanceId`, a session that was started beside
 *  `panel`: its workspace then has what was open there. */
export function arriveWithPanel(instanceId: string, panel: WorkspaceLayout): void {
  arrivingWithPanel = { instanceId, panel };
}

/** Only a read, like {@link arrivesWithNewChat}. */
export function arrivesWithPanel(instanceId: string): WorkspaceLayout | null {
  return arrivingWithPanel?.instanceId === instanceId ? arrivingWithPanel.panel : null;
}

export function arrived(): void {
  arrivingWithNewChat = null;
  arrivingInPlaceOf = null;
  arrivingWithPanel = null;
}

type OpenUrlHandler = (url: string) => boolean;

const openUrlHandlers = new Set<OpenUrlHandler>();

/** Open a web page in the workspace in view. False when it has no browser tab to
 *  open it in. */
export function requestOpenUrl(url: string): boolean {
  return [...openUrlHandlers].some((handle) => handle(url));
}

export function onOpenUrlRequest(handler: OpenUrlHandler): () => void {
  openUrlHandlers.add(handler);
  return () => {
    openUrlHandlers.delete(handler);
  };
}

/** The session was archived or deleted here: its tab closes. */
export function announceSessionGone(instanceId: string): void {
  gone.emit(instanceId);
}

export function onSessionGone(listener: Listener<string>): () => void {
  return gone.listen(listener);
}

export function leaveWorkspacesIn(folder: MachineFolder, href: string): void {
  folderGone.emit({ folder, href });
}

export function onWorkspaceFolderGone(workspaceKey: string, leave: (href: string) => void): () => void {
  return folderGone.listen(({ folder, href }) => {
    if (workspaceIsIn(workspaceKey, folder)) leave(href);
  });
}
