import { describe, expect, it } from 'vitest';

import type { AgentInstanceResponse } from '@/lib/backend-api';
import {
  asksUser,
  awaitsUser,
  folderApart,
  groupStartedSessions,
  hasWorkToStop,
  openAndClosedBelow,
  sessionsStartedBelow,
  withListed,
} from '@/lib/started-sessions';

function session(
  id: string,
  starter: string | null = null,
  over: Partial<AgentInstanceResponse> = {},
): AgentInstanceResponse {
  return {
    id,
    agent_type_id: 't',
    agent_type_name: 'claude',
    name: id,
    status: 'ACTIVE',
    started_at: '2026-01-01T00:00:00.000Z',
    ended_at: null,
    latest_message: null,
    latest_message_at: null,
    machine_id: 'm1',
    instance_metadata: starter ? { started_by_session_id: starter } : null,
    ...over,
  };
}

const ids = (sessions: readonly AgentInstanceResponse[]) => sessions.map((s) => s.id);

describe('groupStartedSessions', () => {
  const at = (minute: number) => ({ started_at: `2026-01-01T00:0${minute}:00.000Z` });

  it('leaves out what is drawn elsewhere, but not what that started', () => {
    const sessions = [session('away'), session('closed', 'away', { status: 'COMPLETED' }), session('here')];
    const started = groupStartedSessions(sessions, new Set(['away']));
    expect(ids(started.own(sessions))).toEqual(['closed', 'here']);
    expect(ids(started.drawn(sessions))).toEqual(['closed', 'here']);
  });

  it('puts a whole chain under the first, in the order they began', () => {
    const sessions = [
      session('grandchild', 'child', at(2)),
      session('late', 'starter', at(3)),
      session('starter'),
      session('other'),
      session('child', 'starter', at(1)),
    ];
    const started = groupStartedSessions(sessions);
    expect(ids(started.own(sessions))).toEqual(['starter', 'other']);
    expect(ids(started.drawn(sessions))).toEqual(['starter', 'child', 'grandchild', 'late', 'other']);
  });

  it('draws one under its starter, not in the group it runs in', () => {
    const starter = session('starter', null, { project: '/repo' });
    const child = session('child', 'starter', { project: '/repo/wt', machine_id: 'm2' });
    const started = groupStartedSessions([starter, child]);
    expect(ids(started.drawn([starter]))).toEqual(['starter', 'child']);
    expect(started.drawn([child])).toEqual([]);
    expect(started.spansMachines).toBe(true);
  });

  it('leaves one where it is when its starter is not in the list, or it is pinned', () => {
    const sessions = [
      session('orphan', 'elsewhere'),
      session('starter'),
      session('pinned', 'starter', { pinned_at: '2026-01-02T00:00:00.000Z' }),
      session('below', 'pinned'),
    ];
    const started = groupStartedSessions(sessions);
    expect(ids(started.own(sessions))).toEqual(['orphan', 'starter', 'pinned']);
    expect(ids(started.under(sessions[2]))).toEqual(['below']);
  });

  it('draws every session once, even where they name each other', () => {
    const sessions = [session('a', 'b'), session('b', 'a'), session('c', 'a'), session('self', 'self')];
    expect(ids(groupStartedSessions(sessions).drawn(sessions)).sort()).toEqual(['a', 'b', 'c', 'self']);
  });
});

describe('folderApart', () => {
  it('names the folder only when it is not the starter’s', () => {
    const starter = session('starter', null, { project: '/repo' });
    expect(folderApart(session('same', 'starter', { project: '/repo' }), starter)).toBeNull();
    expect(folderApart(session('plain', 'starter', { project: '/other/docs' }), starter)).toBe('docs');
    expect(
      folderApart(session('wt', 'starter', { project: '/wt/x', worktree_name: 'checkout-ui' }), starter),
    ).toBe('checkout-ui');
  });
});

describe('sessionsStartedBelow', () => {
  it('finds the whole chain, however the list is ordered', () => {
    const sessions = [
      session('grandchild', 'child'),
      session('other'),
      session('child', 'starter'),
      session('starter'),
    ];
    expect(ids(sessionsStartedBelow('starter', sessions))).toEqual(['child', 'grandchild']);
    expect(sessionsStartedBelow('other', sessions)).toEqual([]);
  });
});

describe('openAndClosedBelow', () => {
  const at = (minute: number) => ({ started_at: `2026-01-01T00:0${minute}:00.000Z` });

  it('takes the closed ones from the server, and what is live from the list', () => {
    const stored = [
      session('open', 'starter', at(3)),
      session('closing', 'starter', at(2)),
      session('closed', 'starter', { ...at(1), status: 'COMPLETED' }),
      session('grandchild', 'closed', at(4)),
      session('deleted', 'starter', at(5)),
    ];
    const listed = [
      session('open', 'starter', { ...at(3), name: 'renamed' }),
      session('closing', 'starter', { ...at(2), status: 'COMPLETED' }),
      session('deleted', 'starter', { ...at(5), status: 'DELETED' }),
      session('other'),
    ];
    const { open, closed } = openAndClosedBelow('starter', withListed(stored, listed));
    expect(ids(open)).toEqual(['open', 'grandchild']);
    expect(open[0].name).toBe('renamed');
    expect(ids(closed)).toEqual(['closed', 'closing']);
  });
});

describe('awaitsUser', () => {
  it('is false for a turn another session began', () => {
    expect(awaitsUser({ status: 'AWAITING_INPUT' })).toBe(true);
    expect(awaitsUser({ status: 'AWAITING_INPUT', instance_metadata: { quiet_turn_end: true } })).toBe(false);
    expect(awaitsUser({ status: 'REVIEWED' })).toBe(false);
  });
});

describe('hasWorkToStop', () => {
  const idle = { status: 'REVIEWED' } as const;

  it('needs open sessions below, and one at work anywhere', () => {
    const working = session('child', 'starter');
    const resting = session('child', 'starter', idle);
    expect(hasWorkToStop('starter', [session('starter', null, idle), working])).toBe(true);
    expect(hasWorkToStop('starter', [session('starter'), resting])).toBe(true);
    expect(hasWorkToStop('starter', [session('starter', null, idle), resting])).toBe(false);
    expect(hasWorkToStop('starter', [session('starter')])).toBe(false);
    const closed = session('child', 'starter', { status: 'COMPLETED' });
    expect(hasWorkToStop('starter', [session('starter'), closed])).toBe(false);
  });

  it('counts one that waits for an answer, not one whose agent is gone', () => {
    const starter = session('starter', null, idle);
    const asking = session('child', 'starter', {
      status: 'AWAITING_INPUT',
      instance_metadata: { started_by_session_id: 'starter', open_prompt: 'p' },
    });
    const gone = session('child', 'starter', { live_state: 'agent_stopped' });
    expect(hasWorkToStop('starter', [starter, asking])).toBe(true);
    expect(hasWorkToStop('starter', [starter, gone])).toBe(false);
  });
});

describe('asksUser', () => {
  it('is about a question, not a turn that merely ended', () => {
    const open = { instance_metadata: { open_prompt: 'm1' } };
    expect(asksUser(session('asked', null, { ...open, status: 'AWAITING_INPUT' }))).toBe(true);
    expect(asksUser(session('ended', null, { status: 'AWAITING_INPUT' }))).toBe(false);
    expect(asksUser(session('answered', null, { ...open, status: 'ACTIVE' }))).toBe(false);
  });
});
