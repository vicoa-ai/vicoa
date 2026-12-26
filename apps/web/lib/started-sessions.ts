import type { AgentInstanceResponse, SessionInstanceMetadata } from '@/lib/backend-api';
import { pathBasename } from '@/lib/project-paths';

/** Sessions that other sessions started (the backend's
 *  `protocol/started_sessions.py`). */

interface WithMetadata {
  instance_metadata?: SessionInstanceMetadata | null;
}

export function startedBySessionId(session: WithMetadata): string | null {
  const id = session.instance_metadata?.started_by_session_id;
  return typeof id === 'string' && id ? id : null;
}

/** Every session `id` started, and those started in turn. */
export function sessionsStartedBelow(
  id: string,
  sessions: readonly AgentInstanceResponse[],
): AgentInstanceResponse[] {
  const seen = new Set([id]);
  const found = [];
  let level = new Set([id]);
  while (level.size > 0) {
    const next = new Set<string>();
    for (const session of sessions) {
      const starter = startedBySessionId(session);
      if (!starter || !level.has(starter) || seen.has(session.id)) continue;
      seen.add(session.id);
      next.add(session.id);
      found.push(session);
    }
    level = next;
  }
  return found;
}

/**
 * Whether the session's agent is waiting on the user. A turn another session
 * began, and will hear the end of, leaves the session idle without that.
 */
export function awaitsUser(session: WithMetadata & { status: string }): boolean {
  return session.status === 'AWAITING_INPUT' && session.instance_metadata?.quiet_turn_end !== true;
}

export interface StartedSessions {
  byStarterId: ReadonlyMap<string, AgentInstanceResponse[]>;
  isUnder: (session: AgentInstanceResponse) => boolean;
  spansMachines: boolean;
  /** `sessions` with, after each, everything drawn under it at any depth. */
  withStarted: (sessions: readonly AgentInstanceResponse[]) => AgentInstanceResponse[];
}

/**
 * Which of the listed sessions go under the one that started them. One whose
 * starter isn't listed (archived, filtered out, not loaded yet) stays where it
 * is, so none disappears; so does a pinned one.
 */
export function groupStartedSessions(listed: readonly AgentInstanceResponse[]): StartedSessions {
  const byId = new Map(listed.map((session) => [session.id, session] as const));
  const byStarterId = new Map<string, AgentInstanceResponse[]>();
  const nested = new Set<string>();
  let spansMachines = false;
  for (const session of listed) {
    const starter = byId.get(startedBySessionId(session) ?? '');
    if (!starter || session.pinned_at || nested.has(session.id)) continue;
    nested.add(session.id);
    if (session.machine_id !== starter.machine_id) spansMachines = true;
    const group = byStarterId.get(starter.id);
    if (group) group.push(session);
    else byStarterId.set(starter.id, [session]);
  }
  const withStarted = (sessions: readonly AgentInstanceResponse[]): AgentInstanceResponse[] =>
    sessions.flatMap((session) => [session, ...withStarted(byStarterId.get(session.id) ?? [])]);
  return { byStarterId, isUnder: (session) => nested.has(session.id), spansMachines, withStarted };
}

/** The folder a session runs in, when its starter's row doesn't tell: the
 *  worktree's name, else the folder's own. */
export function folderApart(
  session: AgentInstanceResponse,
  starter: AgentInstanceResponse,
): string | null {
  if (!session.project || session.project === starter.project) return null;
  return session.worktree_name || pathBasename(session.project);
}
