import { describe, expect, it } from 'vitest';
import { getSessionTitle } from './session-display';

const AT = '2026-12-08T10:00:00Z';

describe('getSessionTitle', () => {
  it('prefers the name', () => {
    expect(
      getSessionTitle({ name: 'Fix the build', latest_message: 'done', latest_message_at: AT }),
    ).toBe('Fix the build');
  });

  it('uses the latest message when there is no name', () => {
    expect(getSessionTitle({ latest_message: 'Refactor auth', latest_message_at: AT })).toBe(
      'Refactor auth',
    );
  });

  it('calls a session with no messages yet "New session"', () => {
    expect(
      getSessionTitle({ latest_message: null, latest_message_at: null, agent_type_name: 'claude code' }),
    ).toBe('New session');
  });

  it('falls back to the agent name when the latest message is an error', () => {
    expect(
      getSessionTitle({
        latest_message: 'API Error: overloaded',
        latest_message_at: AT,
        agent_type_name: 'codex',
      }),
    ).toBe('Codex');
  });

  it('falls back to the agent name when the latest message is empty', () => {
    expect(
      getSessionTitle({ latest_message: '', latest_message_at: AT, agent_type_name: 'claude code' }),
    ).toBe('Claude code');
  });

  it('keeps the agent name when the row does not say whether there are messages', () => {
    expect(getSessionTitle({ agent_type_name: 'codex' })).toBe('Codex');
  });

  it('falls back to "Session" with neither a message nor an agent name', () => {
    expect(getSessionTitle({ latest_message_at: AT })).toBe('Session');
  });
});
