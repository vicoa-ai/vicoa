import { describe, expect, it } from 'vitest';

import type { AgentInstanceResponse } from '@/lib/backend-api';
import {
  awaitsUser,
  folderApart,
  groupStartedSessions,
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

describe('groupStartedSessions', () => {
  it('puts started sessions under their starter, chains included', () => {
    const [starter, other, child, grandchild] = [
      session('starter'),
      session('other'),
      session('child', 'starter'),
      session('grandchild', 'child'),
    ];
    const started = groupStartedSessions([grandchild, starter, other, child]);

    expect(ids(started.byStarterId.get('starter') ?? [])).toEqual(['child']);
    expect(ids(started.byStarterId.get('child') ?? [])).toEqual(['grandchild']);
    const drawn = [grandchild, starter, other, child].filter((s) => !started.isUnder(s));
    expect(ids(started.withStarted(drawn))).toEqual(['starter', 'child', 'grandchild', 'other']);
  });

  it('leaves one where it is when its starter is not listed', () => {
    const [child, grandchild] = [session('child', 'archived'), session('grandchild', 'child')];
    const started = groupStartedSessions([child, grandchild]);
    expect(started.isUnder(child)).toBe(false);
    expect(started.isUnder(grandchild)).toBe(true);
  });

  it('leaves a pinned one where the pin puts it', () => {
    const pinned = session('child', 'starter', { pinned_at: '2026-01-02T00:00:00.000Z' });
    expect(groupStartedSessions([session('starter'), pinned]).isUnder(pinned)).toBe(false);
  });

  it('draws a session listed twice once', () => {
    const child = session('child', 'starter');
    const started = groupStartedSessions([session('starter'), child, child]);
    expect(ids(started.byStarterId.get('starter') ?? [])).toEqual(['child']);
  });

  it('says when machines need naming', () => {
    const starter = session('starter');
    expect(groupStartedSessions([starter, session('a', 'starter')]).spansMachines).toBe(false);
    const away = session('b', 'starter', { machine_id: 'm2' });
    expect(groupStartedSessions([starter, away]).spansMachines).toBe(true);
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

describe('folderApart', () => {
  const starter = session('starter', null, { project: '/repo' });

  it('names the worktree, else the folder, and nothing for the same folder', () => {
    const at = (project: string, worktree_name: string | null = null) =>
      folderApart(session('child', 'starter', { project, worktree_name }), starter);
    expect(at('/repo')).toBeNull();
    expect(at('/repo-worktrees/fix', 'fix-login')).toBe('fix-login');
    expect(at('/elsewhere/docs')).toBe('docs');
  });
});
