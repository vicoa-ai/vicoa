import { CLOSED_STATUSES } from '@/components/dashboard/session-grouping';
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

/** Both lists as one. Of a session in both, `listed` has the newer word. */
export function withListed(
  stored: readonly AgentInstanceResponse[],
  listed: readonly AgentInstanceResponse[],
): AgentInstanceResponse[] {
  return [...new Map([...stored, ...listed].map((session) => [session.id, session] as const)).values()];
}

/** Every session `id` started, in the order they began, open ones apart from
 *  closed ones. */
export function openAndClosedBelow(
  id: string,
  sessions: readonly AgentInstanceResponse[],
): { open: AgentInstanceResponse[]; closed: AgentInstanceResponse[] } {
  const below = sessionsStartedBelow(id, sessions)
    .filter((session) => session.status !== 'DELETED')
    .sort((a, b) => a.started_at.localeCompare(b.started_at));
  return {
    open: below.filter((session) => !CLOSED_STATUSES.has(session.status)),
    closed: below.filter((session) => CLOSED_STATUSES.has(session.status)),
  };
}

/** In the middle of a turn, or coming up to begin one. */
function isAtWork(session: AgentInstanceResponse): boolean {
  if (session.live_state === 'agent_stopped') return false;
  if (session.status === 'ACTIVE' || session.status === 'STARTING') return true;
  return !CLOSED_STATUSES.has(session.status) && !!session.instance_metadata?.open_prompt;
}

/** Whether to offer `Stop all work`: session `id` has open ones below it, and
 *  it or any of them is at work. */
export function hasWorkToStop(id: string, sessions: readonly AgentInstanceResponse[]): boolean {
  const { open } = openAndClosedBelow(id, sessions);
  return open.length > 0 && [...sessions.filter((session) => session.id === id), ...open].some(isAtWork);
}

/**
 * Whether the session's agent is waiting on the user. A turn another session
 * began, and will hear the end of, leaves the session idle without that.
 */
export function awaitsUser(session: WithMetadata & { status: string }): boolean {
  return session.status === 'AWAITING_INPUT' && session.instance_metadata?.quiet_turn_end !== true;
}

export interface StartedSessions {
  /** What is drawn under it: every session it started, and those they started,
   *  side by side in the order they began. */
  under: (session: AgentInstanceResponse) => readonly AgentInstanceResponse[];
  spansMachines: boolean;
  /** The sessions of a group that are drawn in it, not under one elsewhere. */
  own: (group: readonly AgentInstanceResponse[]) => AgentInstanceResponse[];
  /** Every row a group draws, top to bottom: its own and what is under each. */
  drawn: (group: readonly AgentInstanceResponse[]) => AgentInstanceResponse[];
}

/**
 * Which of the listed sessions go under the one that started them, wherever
 * they run. One whose starter isn't listed (archived, filtered out, not loaded
 * yet) stays where it is, so none disappears; so does a pinned one.
 */
export function groupStartedSessions(listed: readonly AgentInstanceResponse[]): StartedSessions {
  const byId = new Map(listed.map((session) => [session.id, session] as const));
  const topOf = (session: AgentInstanceResponse): AgentInstanceResponse => {
    const seen = new Set([session.id]);
    let top = session;
    while (!top.pinned_at) {
      const starter = byId.get(startedBySessionId(top) ?? '');
      if (!starter) break;
      if (seen.has(starter.id)) return session;
      seen.add(starter.id);
      top = starter;
    }
    return top;
  };
  const byTopId = new Map<string, AgentInstanceResponse[]>();
  const nested = new Set<string>();
  let spansMachines = false;
  for (const session of byId.values()) {
    const top = topOf(session);
    if (top.id === session.id) continue;
    nested.add(session.id);
    if (session.machine_id !== top.machine_id) spansMachines = true;
    const group = byTopId.get(top.id);
    if (group) group.push(session);
    else byTopId.set(top.id, [session]);
  }
  for (const group of byTopId.values()) group.sort((a, b) => a.started_at.localeCompare(b.started_at));
  const under = (session: AgentInstanceResponse) => byTopId.get(session.id) ?? [];
  const own = (group: readonly AgentInstanceResponse[]) =>
    group.filter((session) => !nested.has(session.id));
  return {
    under,
    spansMachines,
    own,
    drawn: (group) => own(group).flatMap((session) => [session, ...under(session)]),
  };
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
