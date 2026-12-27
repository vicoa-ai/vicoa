import { describe, expect, it } from 'vitest';

import {
  firstLine,
  messagePreview,
  newestBesidesSessionMessages,
  sessionMessageLine,
  sessionMessageOf,
} from '@/lib/session-messages';

const SENDER = '7d0b0f0e-4a51-4c55-9f0c-2f6f5a0d9a11';
const HEADER = `[From agent session "Review the plan" (${SENDER})]`;

function message(content: string, metadata: Record<string, unknown> | null, sender = 'USER') {
  return { content, message_metadata: metadata, sender_type: sender };
}

const sent = (content: string, extra: Record<string, unknown> = {}) =>
  message(content, { from_session_id: SENDER, from_session_title: 'Review the plan', from_session_agent: 'codex', ...extra });

describe('sessionMessageOf', () => {
  it('reads the sender and drops the header line', () => {
    expect(sessionMessageOf(sent(`${HEADER}\nTwo issues.\n\nBoth in step 3.`))).toEqual({
      fromSessionId: SENDER,
      title: 'Review the plan',
      agentTypeName: 'codex',
      event: null,
      isAnswer: false,
      isInstruction: false,
      body: 'Two issues.\n\nBoth in step 3.',
    });
  });

  it('is null for what a person typed, a quoted header included', () => {
    expect(sessionMessageOf(message('Hello', null))).toBeNull();
    expect(sessionMessageOf(message(`${HEADER}\nHello`, null))).toBeNull();
    expect(sessionMessageOf(message('Done', { from_session_id: SENDER }, 'AGENT'))).toBeNull();
  });

  it('knows an answer, which has no header', () => {
    expect(sessionMessageOf(sent('Yes, allow it', { answers: 'm1' }))).toMatchObject({
      isAnswer: true,
      isInstruction: true,
      body: 'Yes, allow it',
    });
  });

  it('knows what the session that started this one asks of it', () => {
    expect(sessionMessageOf(sent(`${HEADER}\nFix the tests.`, { from_starter: true }))).toMatchObject({
      isInstruction: true,
      body: 'Fix the tests.',
    });
  });

  it('shows what an event carries for people, not what it tells the agent', () => {
    const told = `${HEADER}\nIt is asking which port.\n\nTo answer, run a command.`;
    const asks = sessionMessageOf(sent(told, { session_event: 'asks', session_event_detail: 'Which port?' }));
    expect(asks?.body).toBe('Which port?');
    expect(sessionMessageOf(sent(told, { session_event: 'asks' }))?.body).toBe('');
  });

  it('knows an event, and shows one it has no words for as a message', () => {
    expect(sessionMessageOf(sent(`${HEADER}\nIt failed.`, { session_event: 'failed' }))?.event).toMatchObject({
      words: 'failed',
      tone: 'error',
    });
    expect(sessionMessageOf(sent(`${HEADER}\nHi`, { session_event: 'waved' }))?.event).toBeNull();
    expect(sessionMessageOf(sent(`${HEADER}\nHi`, { session_event: 'toString' }))?.event).toBeNull();
  });

  it('manages without a title', () => {
    const untitled = message(`[From agent session (${SENDER})]\nHi`, { from_session_id: SENDER });
    expect(sessionMessageOf(untitled)).toMatchObject({ title: null, body: 'Hi' });
  });
});

describe('sessionMessageLine', () => {
  const line = (content: string, extra: Record<string, unknown> = {}) => {
    const message = sessionMessageOf(sent(`${HEADER}\n${content}`, extra));
    return message && sessionMessageLine(message);
  };

  it('is what happened, then the first line of what was said', () => {
    expect(line('**Two** issues.\n\nBoth in step 3.')).toBe('Two issues.');
    expect(line('For the agent', { session_event: 'failed' })).toBe('failed');
    expect(line('For the agent', { session_event: 'asks', session_event_detail: 'Which port?\n1. 80' })).toBe(
      'is asking: Which port?',
    );
  });

  it('starts at the first line with text', () => {
    expect(firstLine('\n\nHello')).toBe('Hello');
    expect(firstLine('')).toBe('');
  });
});

describe('messagePreview', () => {
  it('names the sender instead of showing the header', () => {
    expect(messagePreview(`${HEADER}\nTwo issues.`)).toBe('↪ Review the plan: Two issues.');
    expect(messagePreview(`[From agent session (${SENDER})]\nHi`)).toBe('↪ Another session: Hi');
  });

  it('leaves any other text alone', () => {
    expect(messagePreview('Fix the tests')).toBe('Fix the tests');
    expect(messagePreview(`See ${HEADER}`)).toBe(`See ${HEADER}`);
  });
});

describe('newestBesidesSessionMessages', () => {
  const question = message('Which one?', null, 'AGENT');

  it('passes over what arrives while a question is open', () => {
    expect(newestBesidesSessionMessages([question, sent(`${HEADER}\nDone.`)])).toBe(question);
  });

  it('stops at an answer another session gave', () => {
    const answer = sent('The first', { answers: 'm1' });
    expect(newestBesidesSessionMessages([question, answer])).toBe(answer);
    expect(newestBesidesSessionMessages([])).toBeUndefined();
  });
});
