import { describe, expect, it } from 'vitest';
import type { MessageResponse } from '@/lib/backend-api';
import { groupMessagesByDate } from '@/lib/message-grouping';
import { buildPermissionModeRequestMessage } from '@/lib/session-control-messages';
import {
  buildTranscriptItems,
  computeTranscriptPrompts,
  computeTranscriptTurns,
  itemAgentType,
  hasTranscriptMessages,
  orderTranscriptMessages,
} from './session-transcript';

const base: MessageResponse = {
  id: 'x',
  content: '',
  sender_type: 'agent',
  created_at: '2026-01-01T00:00:00.000Z',
  requires_user_input: false,
  message_metadata: null,
};

let clock = 0;
const at = () => new Date(Date.UTC(2026, 0, 1, 0, 0, ++clock)).toISOString();

const agent = (id: string, content: string, meta: MessageResponse['message_metadata'] = null): MessageResponse => ({
  ...base,
  id,
  content,
  created_at: at(),
  message_metadata: meta,
});
const user = (id: string, content: string, meta: MessageResponse['message_metadata'] = null): MessageResponse => ({
  ...agent(id, content, meta),
  sender_type: 'user',
});
const tool = (id: string, path: string) => agent(id, `Using tool: **Read** - \`${path}\``);

function build(messages: MessageResponse[], showThinking = false) {
  return buildTranscriptItems(groupMessagesByDate(orderTranscriptMessages(messages)), {
    agentTypeName: 'claude code',
    showThinking,
  });
}

describe('buildTranscriptItems', () => {
  it('draws changed settings above the message that asked for them', () => {
    const run_with = { model: 'fable', replaces: { model: 'opus' } };
    const items = build([user('u1', 'go'), agent('a1', 'done'), user('u2', 'now this', { run_with }), agent('a2', 'done')]);
    expect(items.map(({ key }) => key).slice(1)).toEqual(['u1', 'a1', 'set-u2', 'u2', 'a2']);
  });

  it('draws one line for a permission mode in place of the request and its confirmation', () => {
    const items = build([
      user('u1', buildPermissionModeRequestMessage('plan', 'Plan', 'default')),
      agent('a1', 'Permission mode changed to plan'),
    ]);
    expect(items.map(({ type }) => type)).toEqual(['separator', 'setting-change']);
  });

  it('collapses a run of tool uses into one tool-group keyed on its first message', () => {
    const items = build([user('u1', 'go'), tool('t1', '/a'), tool('t2', '/b'), agent('a1', 'done')]);
    expect(items.map((it) => it.type)).toEqual(['separator', 'message', 'tool-group', 'message']);
    const group = items[2];
    expect(group.type === 'tool-group' && group.key).toBe('tools-t1');
    expect(group.type === 'tool-group' && group.messages.map((m) => m.id)).toEqual(['t1', 't2']);
  });

  it('keeps interactive and thinking rows out of tool groups', () => {
    const items = build([
      tool('t1', '/a'),
      agent('q1', 'Using tool: AskUserQuestion', { }),
      tool('t2', '/b'),
      agent('th', 'hmm', { thinking: { text: 'hmm' } }),
      tool('t3', '/c'),
    ]);
    // q1 has no ask-user payload so it is still a tool line; the thinking
    // row splits the run.
    expect(items.map((it) => it.type)).toEqual(['separator', 'tool-group', 'message', 'tool-group']);
    expect(items[2].type === 'message' && items[2].message.id).toBe('th');
  });

  it('buckets sub-agent children into their own group before collapsing', () => {
    const child = (id: string) =>
      agent(id, `Using tool: **Grep** - \`${id}\``, {
        subagent: { tool_use_id: 'tu-1', subagent_type: 'explore', description: 'Map it', role: 'step' },
      });
    const items = build([tool('t1', '/a'), child('c1'), tool('t2', '/b'), child('c2'), agent('a1', 'ok')]);
    expect(items.map((it) => it.type)).toEqual([
      'separator',
      'tool-group',
      'subagent-group',
      'tool-group',
      'message',
    ]);
    const sub = items[2];
    expect(sub.type === 'subagent-group' && sub.messages.map((m) => m.id)).toEqual(['c1', 'c2']);
  });

  it('appends the thinking indicator only when asked, and it does not count as content', () => {
    expect(hasTranscriptMessages(build([], true))).toBe(false);
    const items = build([user('u1', 'hi')], true);
    expect(items[items.length - 1]).toEqual({ type: 'thinking', key: 'thinking' });
    expect(hasTranscriptMessages(items)).toBe(true);
  });

  it('hides control messages and the legacy waiting placeholder', () => {
    const items = build([agent('w', 'Waiting for your input...'), user('u1', 'real')]);
    expect(items.map((it) => it.type)).toEqual(['separator', 'message']);
  });
});

describe('a chat that switched agents', () => {
  it('reads each row the way its own agent writes', () => {
    const replaces = { agent: 'claude', model: 'opus' };
    const items = build([
      user('u1', 'go'),
      tool('t1', '/a'),
      user('u2', 'your turn', { run_with: { agent: 'codex', model: 'gpt', replaces } }),
      tool('t2', '/a'),
    ]);
    expect(items.slice(1).map((item) => [item.key, itemAgentType(item, 'Codex')])).toEqual([
      ['u1', 'claude'],
      ['tools-t1', 'claude'],
      ['set-u2', 'codex'],
      ['u2', 'codex'],
      ['tools-t2', 'codex'],
    ]);
  });
});

describe('orderTranscriptMessages', () => {
  it('drops pending and cancelled queued user rows, keeps consumed ones', () => {
    const ordered = orderTranscriptMessages([
      user('q', 'queued', { queue: { status: 'queued' } }),
      user('c', 'cancelled', { queue: { status: 'cancelled' } }),
      user('k', 'consumed', { queue: { status: 'consumed' } }),
      agent('a', 'reply'),
    ]);
    expect(ordered.map((m) => m.id)).toEqual(['k', 'a']);
  });

  it('keeps a queued answer summary and decline, which nothing ever consumes', () => {
    const summary =
      'Q: Pick a color\nA: Red\n{"type":"control","action":"persist_only","kind":"ask_user_question_summary","value":"v1:e30"}';
    const declined = 'Declined to answer\n{"type":"control","action":"persist_only"}';
    const ordered = orderTranscriptMessages([
      agent('ask', 'question'),
      user('ans', summary, { queue: { status: 'queued' } }),
      user('dec', declined, { queue: { status: 'steer' } }),
      user('pend', 'later', { queue: { status: 'queued' } }),
      user('gone', summary, { queue: { status: 'cancelled' } }),
      agent('a', 'reply'),
    ]);
    expect(ordered.map((m) => m.id)).toEqual(['ask', 'ans', 'dec', 'a']);
  });

  it('never hides agent rows on queue metadata', () => {
    const ordered = orderTranscriptMessages([agent('a', 'x', { queue: { status: 'queued' } })]);
    expect(ordered.map((m) => m.id)).toEqual(['a']);
  });
});

describe('computeTranscriptPrompts', () => {
  it('lists each prompt with its row and the last reply of its turn', () => {
    const items = build([
      user('u1', 'fix   the\nbuild'),
      tool('t1', '/a'),
      agent('a1', 'Looking'),
      agent('a2', 'Fixed **the** [build](https://x.test)'),
      user('u2', 'thanks'),
    ]);
    const prompts = computeTranscriptPrompts(items);
    expect(prompts).toEqual([
      { key: 'u1', itemIndex: 1, prompt: 'fix the build', reply: 'Fixed the build' },
      { key: 'u2', itemIndex: 5, prompt: 'thanks', reply: null },
    ]);
  });

  it('skips thinking and tool rows when picking the reply', () => {
    const items = build([
      user('u1', 'go'),
      agent('a1', 'Answer'),
      agent('th', 'pondering', { thinking: { text: 'pondering' } }),
      tool('t1', '/a'),
    ]);
    expect(computeTranscriptPrompts(items)[0]?.reply).toBe('Answer');
  });

  it('names attachments when nothing was typed', () => {
    const items = build([user('u1', '', { attachments: [{ id: 'f1' }, { id: 'f2' }] })]);
    expect(computeTranscriptPrompts(items)[0]?.prompt).toBe('2 attachments');
  });

  it('counts what the starter asks as a prompt, and not how a started session did', () => {
    const from = { from_session_id: 's1', from_session_title: 'Docs' };
    const items = build([
      user('u1', 'Fix the tests', { ...from, from_starter: true }),
      agent('a1', 'On it'),
      user('u2', 'Written', { ...from, session_event: 'turn_ended', session_event_detail: 'Written' }),
      agent('a2', 'Both done'),
    ]);
    expect(computeTranscriptPrompts(items)).toMatchObject([{ key: 'u1', reply: 'Both done' }]);
  });
});

describe('computeTranscriptTurns', () => {
  it('anchors copy text on the last agent message of each turn', () => {
    const items = build([user('u1', 'q'), agent('a1', 'first'), agent('a2', 'second'), user('u2', 'again'), agent('a3', 'third')]);
    const turns = computeTranscriptTurns(items);
    expect(turns.has('a1')).toBe(false);
    expect(turns.get('a2')).toContain('second');
    expect(turns.get('a3')).toContain('third');
  });

  it("gives a scheduled run's result a footer of its own", () => {
    const items = build([
      user('u1', 'go'),
      agent('a1', 'Done.'),
      agent('r1', 'Two PRs need you.', { agent_report: { session_id: 's1', title: 'PR check' } }),
    ]);
    expect([...computeTranscriptTurns(items)]).toEqual([
      ['r1', 'Two PRs need you.'],
      ['a1', 'Done.'],
    ]);
  });

  it("leaves out Vicoa's own lines", () => {
    const items = build([
      user('u1', 'go'),
      agent('a1', 'Done.'),
      agent('m1', 'Saved to memory: x', {
        agent_memory: { action: 'remember', line: 'x', revision: 1, agent_profile_id: 'p1' },
      }),
    ]);
    expect(items.map((item) => item.type)).toEqual(['separator', 'message', 'message', 'agent-line']);
    expect([...computeTranscriptTurns(items)]).toEqual([['a1', 'Done.']]);
    expect(computeTranscriptPrompts(items)[0].reply).toBe('Done.');
  });
});
