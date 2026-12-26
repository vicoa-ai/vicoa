import { describe, expect, it } from 'vitest';
import { rollupOf, type RollupSession } from './rollup';

const now = Date.parse('2026-12-10T12:00:00Z');
const ago = (min: number) => new Date(now - min * 60_000).toISOString();

function session(id: string, status: string, minutes: number, extra: Partial<RollupSession> = {}): RollupSession {
  return {
    id,
    status,
    started_at: ago(minutes + 60),
    latest_message_at: ago(minutes),
    last_heartbeat_at: ago(0),
    machine_id: 'm1',
    ...extra,
  };
}

describe('rollupOf', () => {
  it('says a workspace is working when a reachable session is active', () => {
    expect(rollupOf([session('a', 'ACTIVE', 1), session('b', 'REVIEWED', 5)], now)).toMatchObject({
      working: true,
      running: 1,
    });
  });

  it('does not call a session with a long-dead heartbeat working', () => {
    const dead = session('a', 'ACTIVE', 1, { last_heartbeat_at: ago(60 * 24) });
    expect(rollupOf([dead], now).working).toBe(false);
  });

  it("shows the blue dot for my session waiting, not someone else's", () => {
    expect(rollupOf([session('a', 'AWAITING_INPUT', 1)], now).unread).toBe(true);
    expect(rollupOf([session('a', 'AWAITING_INPUT', 1, { owner: { id: 'u2' } })], now).unread).toBe(false);
  });

  it('shows no blue dot for a session whose turn another session began', () => {
    const quiet = session('a', 'AWAITING_INPUT', 1, { instance_metadata: { quiet_turn_end: true } });
    expect(rollupOf([quiet], now)).toMatchObject({ unread: false, waiting: null });
  });

  it('picks the session that moved last', () => {
    const rollup = rollupOf([session('old', 'REVIEWED', 90), session('new', 'REVIEWED', 3)], now);
    expect(rollup.latest?.id).toBe('new');
    expect(rollupOf([], now)).toEqual({
      count: 0,
      running: 0,
      working: false,
      unread: false,
      waiting: null,
      latest: null,
    });
  });

  it('points at the newest of my sessions waiting on me', () => {
    const rollup = rollupOf(
      [
        session('older', 'AWAITING_INPUT', 30),
        session('newer', 'AWAITING_INPUT', 10),
        session('theirs', 'AWAITING_INPUT', 1, { owner: { id: 'u2' } }),
        session('moved-last', 'REVIEWED', 0),
      ],
      now,
    );
    expect(rollup.waiting?.id).toBe('newer');
    expect(rollup.latest?.id).toBe('moved-last');
    expect(rollupOf([session('theirs', 'AWAITING_INPUT', 1, { owner: { id: 'u2' } })], now).waiting).toBeNull();
  });

  it('counts its sessions, whatever they are doing', () => {
    const sessions = [session('a', 'REVIEWED', 90), session('b', 'AWAITING_INPUT', 3), session('c', 'ACTIVE', 1)];
    expect(rollupOf(sessions, now).count).toBe(3);
  });
});
