import { describe, expect, it } from 'vitest';
import type { MessageResponse } from '@/lib/backend-api';
import { refusedModeChanges, saysModeRefused } from './mode-refusals';
import {
  buildAgentTypeControlMessage,
  buildPermissionModeRequestMessage,
  findInitialPermissionMode,
  findLatestAgentMode,
  findLatestPermissionMode,
} from './session-control-messages';

function row(id: string, sender_type: string, content: string): MessageResponse {
  return { id, content, sender_type, created_at: '', requires_user_input: false, message_metadata: null };
}
const asks = (id: string, mode: string) => row(id, 'user', buildPermissionModeRequestMessage(mode));
const agent = (id: string, content: string) => row(id, 'agent', content);
const REFUSAL = 'Failed to change permission mode: Skip permissions is turned off.';

describe('saysModeRefused', () => {
  it.each([
    REFUSAL,
    'Cannot change permission mode: Claude client not initialized',
    'Failed to set permission mode to bypass permissions',
    'Failed to change mode to yolo.',
    "Invalid mode 'yolo'. Available modes: ask, code.",
    'Mode switching is not supported by this agent.',
    'Failed to change agent mode to plan.',
    'Antigravity does not support permission mode auto',
    'Pi sets its approval mode at launch. Start a new session to use “plan”.',
    "Full Access isn't available in this Codex",
  ])('knows %s', (content) => expect(saysModeRefused(content)).toBe(true));

  it.each([
    'Permission mode changed to plan',
    'Failed to change model. Please try again or restart the session.',
    'The tests failed to change mode as expected.',
  ])('leaves %s', (content) => expect(saysModeRefused(content)).toBe(false));
});

describe('refusedModeChanges', () => {
  it('matches each answer to the oldest request without one', () => {
    const messages = [
      asks('1', 'bypassPermissions'),
      asks('2', 'plan'),
      agent('3', REFUSAL),
      agent('4', 'Permission mode changed to plan'),
    ];
    expect([...refusedModeChanges(messages)]).toEqual(['1']);
  });

  it('reads an answer that arrives behind other messages', () => {
    const messages = [asks('1', 'auto'), agent('2', 'Still reading.'), row('3', 'USER', 'go on'), agent('4', REFUSAL)];
    expect([...refusedModeChanges(messages)]).toEqual(['1']);
  });

  it('ignores a refusal nobody asked for', () => {
    expect(refusedModeChanges([agent('1', REFUSAL)]).size).toBe(0);
  });
});

describe('the mode a session runs in', () => {
  it('is the last one it took', () => {
    const messages = [asks('1', 'plan'), agent('2', 'Permission mode changed to plan'), asks('3', 'bypassPermissions'), agent('4', REFUSAL)];
    expect(findLatestPermissionMode(messages)).toBe('plan');
  });

  it('is left to the session when it took none', () => {
    const messages = [asks('1', 'bypassPermissions'), agent('2', REFUSAL)];
    expect(findLatestPermissionMode(messages)).toBeNull();
    expect(findInitialPermissionMode(messages)).toBeNull();
  });

  it('counts a refused agent mode out too', () => {
    const messages = [row('1', 'user', buildAgentTypeControlMessage('plan')), agent('2', 'Failed to change agent mode to plan.')];
    expect(findLatestAgentMode(messages)).toBeNull();
  });
});
