import type { AgentInstanceResponse, SessionInstanceMetadata } from '@/lib/backend-api';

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

export interface StarterGroup {
  session: AgentInstanceResponse;
  /** At any depth: a session that a started one started stands beside it. */
  started: AgentInstanceResponse[];
}

/**
 * One group of the sidebar, with each session it holds under the one there
 * that started it. A session whose starter is elsewhere (another worktree,
 * pinned, archived) keeps its own place, so the list goes on saying where each
 * one runs.
 */
export function groupByStarter(sessions: readonly AgentInstanceResponse[]): StarterGroup[] {
  const byId = new Map(sessions.map((session) => [session.id, session] as const));
  const topOf = (session: AgentInstanceResponse): AgentInstanceResponse => {
    const seen = new Set([session.id]);
    let top = session;
    for (;;) {
      const starter = byId.get(startedBySessionId(top) ?? '');
      if (!starter) return top;
      if (seen.has(starter.id)) return session;
      seen.add(starter.id);
      top = starter;
    }
  };
  const under = new Map<string, AgentInstanceResponse[]>();
  const tops: AgentInstanceResponse[] = [];
  for (const session of sessions) {
    const top = topOf(session);
    if (top === session) {
      tops.push(session);
      continue;
    }
    const started = under.get(top.id);
    if (started) started.push(session);
    else under.set(top.id, [session]);
  }
  return tops.map((session) => ({ session, started: under.get(session.id) ?? [] }));
}

export function inDrawnOrder(sessions: readonly AgentInstanceResponse[]): AgentInstanceResponse[] {
  return groupByStarter(sessions).flatMap(({ session, started }) => [session, ...started]);
}
