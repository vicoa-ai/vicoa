import { describe, expect, it } from 'vitest';

import type { AgentInstanceResponse } from '@/lib/backend-api';
import {
  awaitsUser,
  groupByStarter,
  inDrawnOrder,
  sessionsStartedBelow,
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

describe('groupByStarter', () => {
  const groups = (sessions: AgentInstanceResponse[]) =>
    groupByStarter(sessions).map((group) => [group.session.id, ...ids(group.started)]);

  it('puts every session of a chain beside the others, under the first', () => {
    const sessions = [
      session('grandchild', 'child'),
      session('starter'),
      session('other'),
      session('child', 'starter'),
    ];
    expect(groups(sessions)).toEqual([['starter', 'grandchild', 'child'], ['other']]);
    expect(ids(inDrawnOrder(sessions))).toEqual(['starter', 'grandchild', 'child', 'other']);
  });

  it('leaves one where it is when its starter is not in the list', () => {
    expect(groups([session('child', 'elsewhere'), session('grandchild', 'child')])).toEqual([
      ['child', 'grandchild'],
    ]);
  });

  it('draws every session once, even where they name each other', () => {
    const sessions = [session('a', 'b'), session('b', 'a'), session('c', 'a'), session('self', 'self')];
    expect(ids(inDrawnOrder(sessions)).sort()).toEqual(['a', 'b', 'c', 'self']);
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

describe('awaitsUser', () => {
  it('is false for a turn another session began', () => {
    expect(awaitsUser({ status: 'AWAITING_INPUT' })).toBe(true);
    expect(awaitsUser({ status: 'AWAITING_INPUT', instance_metadata: { quiet_turn_end: true } })).toBe(false);
    expect(awaitsUser({ status: 'REVIEWED' })).toBe(false);
  });
});
