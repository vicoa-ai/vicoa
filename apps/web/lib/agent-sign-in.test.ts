import { describe, expect, it } from 'vitest';

import { signInStep } from '@/components/dashboard/agent-sign-in-dialog';
import { asksToSignIn, canSignInFromApp, findSignInPrompt, parseAgentSignIn } from './agent-sign-in';
import type { MessageResponse } from './backend-api';
import { buildModelControlMessage } from './session-config-utils';
import { RpcError } from './ws-client';

let count = 0;
function message(sender_type: string, content: string, message_metadata?: Record<string, unknown>): MessageResponse {
  count += 1;
  const created_at = new Date(count * 1000).toISOString();
  return { id: `m${count}`, content, sender_type, created_at, requires_user_input: false, message_metadata };
}
const failure = () => message('AGENT', 'Not logged in', { sign_in: { agent: 'claude' } });

describe('findSignInPrompt', () => {
  it('finds the failure and the message it left unanswered', () => {
    const [asked, failed] = [message('USER', 'fix the build'), failure()];
    const messages = [message('USER', 'hi'), message('AGENT', 'hello'), asked, failed];
    expect(findSignInPrompt(messages)).toEqual({ messageId: failed.id, agent: 'claude', unanswered: asked });
    expect(asksToSignIn(failed)).toBe(true);
  });

  it('is over once the user has sent another message', () => {
    expect(findSignInPrompt([message('USER', 'a'), failure(), message('USER', 'b')])).toBeNull();
    const answered = [message('USER', 'a'), failure(), message('USER', 'b'), message('AGENT', 'done')];
    expect(findSignInPrompt(answered)).toBeNull();
  });

  it('outlives a changed setting', () => {
    const [asked, failed] = [message('USER', 'a'), failure()];
    const switched = message('USER', buildModelControlMessage('opus'));
    expect(findSignInPrompt([asked, failed, switched])?.unanswered).toBe(asked);
  });

  it('has nothing to send again when the message is not in view or not the user’s own', () => {
    expect(findSignInPrompt([failure()])?.unanswered).toBeNull();
    const fromSession = message('USER', 'Message from session "Plan"\n\nhi', { from_session_id: 's1' });
    expect(findSignInPrompt([fromSession, failure()])?.unanswered).toBeNull();
  });
});

describe('canSignInFromApp', () => {
  it('needs a daemon that can and an agent it can do it for', () => {
    const machine = { metadata: { capabilities: ['agent-status', 'agent-sign-in'] } };
    expect(canSignInFromApp(machine, 'codex')).toBe(true);
    expect(canSignInFromApp(machine, 'opencode')).toBe(false);
    expect(canSignInFromApp({ metadata: { capabilities: ['agent-status'] } }, 'codex')).toBe(false);
  });
});

describe('parseAgentSignIn', () => {
  const waiting = { id: 's', phase: 'waiting', takes_code: true, opens_page: true, url: 'https://claude.ai/x' };

  it('keeps the error of a failed sign-in, and throws when there is none to follow', () => {
    expect(parseAgentSignIn({ ...waiting, phase: 'failed', error: 'No' })).toMatchObject({ phase: 'failed', error: 'No' });
    expect(() => parseAgentSignIn({ error: 'That sign-in is over.' })).toThrow(RpcError);
  });

  it('takes only a web link', () => {
    expect(parseAgentSignIn(waiting).url).toBe('https://claude.ai/x');
    expect(parseAgentSignIn({ ...waiting, url: 'file:///etc/passwd' }).url).toBeUndefined();
  });

  it('decides what the user has to do', () => {
    const claude = parseAgentSignIn(waiting);
    expect(signInStep(null, true)).toBe('starting');
    expect(signInStep(claude, true)).toBe('in-browser');
    expect(signInStep(claude, false)).toBe('bring-code');
    const device = parseAgentSignIn({ ...waiting, takes_code: false, user_code: 'AB-CD' });
    expect(signInStep(device, false)).toBe('type-code');
    expect(signInStep(parseAgentSignIn({ ...waiting, phase: 'done' }), false)).toBe('done');
  });
});
