/**
 * What a collapsed workspace row in the sidebar says about the sessions under
 * it: the states a session row shows (a working loader, the blue "awaiting
 * input" dot), and how many there are.
 *
 * Computed from the rows the sidebar holds, so only sessions that pass the
 * sidebar's filters and have been loaded count.
 */

import { isReachable, resolveLiveState, type LivenessInstanceFields } from '@/lib/session-liveness';
import { isWithinResumeGrace } from '@/lib/session-resume';

export interface RollupSession extends LivenessInstanceFields {
  id: string;
  status: string;
  latest_message_at?: string | null;
  started_at: string;
  /** Set only on someone else's session: its waiting is its owner's. */
  owner?: unknown;
}

export interface WorkspaceRollup<T extends RollupSession> {
  /** How many sessions it holds: the rows it shows once expanded. */
  count: number;
  /** Some session is working (ACTIVE, and its agent is reachable). */
  working: boolean;
  /** Some session of mine is waiting on me. */
  unread: boolean;
  /** The newest of my sessions waiting on me: what the blue dot points at,
      so opening the row takes you there. */
  waiting: T | null;
  /** The session that moved last: where opening the row takes you when
      nothing waits and no tab was left in front. */
  latest: T | null;
}

function lastMoved(session: RollupSession): number {
  const t = Date.parse(session.latest_message_at || session.started_at);
  return Number.isNaN(t) ? 0 : t;
}

export function rollupOf<T extends RollupSession>(sessions: readonly T[], now: number): WorkspaceRollup<T> {
  let working = false;
  let waiting: T | null = null;
  let latest: T | null = null;
  for (const session of sessions) {
    const live = isWithinResumeGrace(session.id, now) ? 'live' : resolveLiveState(session, undefined, now);
    if (session.status === 'ACTIVE' && isReachable(live)) working = true;
    if (session.status === 'AWAITING_INPUT' && !session.owner) {
      if (!waiting || lastMoved(session) > lastMoved(waiting)) waiting = session;
    }
    if (!latest || lastMoved(session) > lastMoved(latest)) latest = session;
  }
  return { count: sessions.length, working, unread: waiting !== null, waiting, latest };
}
