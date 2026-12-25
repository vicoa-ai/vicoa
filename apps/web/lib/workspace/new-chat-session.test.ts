import { describe, expect, it } from 'vitest';
import { sessionForNewChat } from './new-chat-session';

const NOW = Date.parse('2026-12-25T12:00:00Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const session = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  status: 'REVIEWED',
  machine_id: 'mac',
  project: '~/app',
  home_dir: '/Users/ada',
  started_at: ago(600),
  latest_message_at: ago(60),
  last_heartbeat_at: ago(0),
  ...over,
});
const machine = (machine_id: string, minutes = 0) => ({ machine_id, last_heartbeat_at: ago(minutes) });
const app = { machineId: 'mac', path: '/Users/ada/app' };

const pick = (
  sessions: ReturnType<typeof session>[],
  folders = [app],
  machines = [machine('mac'), machine('linux')],
) => sessionForNewChat(sessions, folders, machines, NOW)?.id ?? null;

describe('sessionForNewChat', () => {
  it('takes the session in the folder that moved last, however the path is written', () => {
    const sessions = [
      session('old', { latest_message_at: ago(90) }),
      session('new', { project: '/Users/ada/app/', latest_message_at: ago(5) }),
    ];
    expect(pick(sessions)).toBe('new');
  });

  it('leaves out other folders: a subfolder, a worktree, the same path on another machine', () => {
    expect(
      pick([
        session('sub', { project: '~/app/apps/web' }),
        session('worktree', { project: '~/app-worktrees/fix/app' }),
        session('elsewhere', { machine_id: 'linux' }),
      ]),
    ).toBeNull();
  });

  it("leaves out archived sessions and other people's", () => {
    expect(
      pick([session('archived', { status: 'COMPLETED' }), session('theirs', { owner: { id: 'u2' } })]),
    ).toBeNull();
  });

  it('of a project on two machines, takes the one that is online', () => {
    const sessions = [
      session('linux', { machine_id: 'linux', latest_message_at: ago(1), last_heartbeat_at: ago(30) }),
      session('mac'),
    ];
    const folders = [app, { machineId: 'linux', path: '~/app' }];
    expect(pick(sessions, folders)).toBe('linux');
    expect(pick(sessions, folders, [machine('mac'), machine('linux', 30)])).toBe('mac');
    expect(pick([sessions[0]], folders, [machine('mac'), machine('linux', 30)])).toBeNull();
  });
});
