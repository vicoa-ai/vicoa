/**
 * Which workspace a session belongs to. A workspace is one folder (a worktree,
 * or a project folder without worktrees) on one machine, so two sessions in
 * the same worktree share one layout, one set of open files and one Changes
 * view. A session with nothing to reach (no machine or folder, or one someone
 * else owns) gets a chat-only workspace of its own.
 */

import { canonicalPath } from '@/lib/project-paths';

export interface WorkspaceSessionFields {
  instanceId: string;
  machineId: string | null | undefined;
  /** The session's working folder (`project` on the session), `~` allowed. */
  cwd: string | null | undefined;
  homeDir: string | null | undefined;
  /** An absent flag (an older backend) reads as the owner. */
  isOwner: boolean | null | undefined;
}

export interface WorkspaceIdentity {
  key: string;
  /** Null for a chat-only workspace. */
  machineId: string | null;
  /** Absolute when the home dir is known; null for a chat-only workspace. */
  cwd: string | null;
  homeDir: string | null;
  /** Files, Changes and terminals are offered: an owned session with a
   *  machine and a folder. */
  hasFolder: boolean;
}

export function workspaceFor(session: WorkspaceSessionFields): WorkspaceIdentity {
  const owned = session.isOwner !== false;
  const machineId = session.machineId || null;
  const cwd = session.cwd?.trim() ? canonicalPath(session.cwd, session.homeDir) : null;
  if (!owned || !machineId || !cwd) {
    return {
      key: `session:${session.instanceId}`,
      machineId: null,
      cwd: null,
      homeDir: session.homeDir ?? null,
      hasFolder: false,
    };
  }
  return { key: `${machineId}:${cwd}`, machineId, cwd, homeDir: session.homeDir ?? null, hasFolder: true };
}
