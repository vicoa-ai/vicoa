import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MessageResponse } from '@/lib/backend-api';
import { splitInlineReasoning } from './inline-reasoning';
import { parseThinkingPayload } from '@/components/dashboard/thinking-card';
import { getInlineReasoning, getMessageVisibleText } from '@/components/dashboard/chat-message-item';
import { getMessageSearchText } from '@/lib/chat-search';

const agentMessage = (content: string, sender_type = 'agent'): MessageResponse => ({
  id: 'm1',
  content,
  sender_type,
  created_at: '2026-01-01T00:00:00.000Z',
  requires_user_input: false,
  message_metadata: null,
});

// Shared with the daemon's splitter (test_inline_reasoning.py), so the two
// cannot drift apart.
interface SharedCase {
  name: string;
  input: string;
  reasoning: string;
  answer: string;
}
const { cases } = JSON.parse(
  readFileSync(
    join(process.cwd(), '../../backend/src/integrations/headless/tests/inline_reasoning_cases.json'),
    'utf-8',
  ),
) as { cases: SharedCase[] };

describe('splitInlineReasoning', () => {
  it.each(cases)('$name', ({ input, reasoning, answer }) => {
    const split = splitInlineReasoning(input) ?? { reasoning: '', answer: input.trim() };
    expect(split).toEqual({ reasoning, answer });
  });

  it('keeps separate blocks as separate paragraphs', () => {
    expect(splitInlineReasoning('<think>a</think>\n<think>b</think>c')).toEqual({
      reasoning: 'a\n\nb',
      answer: 'c',
    });
  });
});

describe('inline reasoning in stored messages', () => {
  it('makes a reasoning-only agent row a thinking row', () => {
    expect(parseThinkingPayload(agentMessage('<mm:think>only reasoning'))).toEqual({ source: 'inline' });
    expect(parseThinkingPayload(agentMessage('<mm:think>r</mm:think>answer'))).toBeNull();
    expect(parseThinkingPayload(agentMessage('<mm:think>a user pasted this', 'user'))).toBeNull();
  });

  it('shows only the answer of a mixed row, with its reasoning separate', () => {
    const message = agentMessage('<mm:think>weigh it</mm:think>\n\nThe answer.');
    expect(getMessageVisibleText(message)).toBe('The answer.');
    expect(getInlineReasoning(message)).toBe('weigh it');
    expect(getMessageSearchText(message, 'opencode')).toContain('weigh it');
  });

  it('leaves rows without inline reasoning alone', () => {
    const message = agentMessage('Just an answer.');
    expect(getMessageVisibleText(message)).toBe('Just an answer.');
    expect(getInlineReasoning(message)).toBeNull();
  });
});
