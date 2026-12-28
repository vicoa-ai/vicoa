import { describe, expect, it } from 'vitest';
import type { MessageResponse } from '@/lib/backend-api';
import { groupMessagesByDate } from '@/lib/message-grouping';
import { buildTranscriptItems, orderTranscriptMessages, type TranscriptItem } from './session-transcript';
import { applyTurnFolds, computeTurnFolds, formatWorkDuration } from './turn-folds';

let clock = 0;
const at = (seconds = 1) => new Date(Date.UTC(2026, 0, 1, 0, 0, (clock += seconds))).toISOString();

const agent = (
  id: string,
  content: string,
  extra: Partial<MessageResponse> = {},
  seconds = 1,
): MessageResponse => ({
  id,
  content,
  sender_type: 'agent',
  created_at: at(seconds),
  requires_user_input: false,
  message_metadata: null,
  ...extra,
});
const user = (id: string, content = 'go') => agent(id, content, { sender_type: 'user' });
const tool = (id: string, path: string) => agent(id, `Using tool: **Read** - \`${path}\``);
const thought = (id: string) => agent(id, 'hmm', { message_metadata: { thinking: { source: 'claude' } } });

function build(messages: MessageResponse[]): TranscriptItem[] {
  return buildTranscriptItems(groupMessagesByDate(orderTranscriptMessages(messages)), {
    agentTypeName: 'claude code',
  });
}

const keysOf = (items: TranscriptItem[]) => items.filter((item) => item.type !== 'separator').map((item) => item.key);

describe('computeTurnFolds', () => {
  it('folds everything before the last reply of a finished turn', () => {
    const items = build([
      user('u1'),
      thought('th1'),
      agent('a1', 'Looking at the config.'),
      tool('t1', '/a'),
      tool('t2', '/b'),
      agent('a2', 'Done: fixed it.'),
    ]);
    const folds = computeTurnFolds(items, { lastTurnLive: false });
    expect(folds).toHaveLength(1);
    expect(folds[0].key).toBe('fold-u1');
    expect(folds[0].afterKey).toBe('u1');
    expect(folds[0].hiddenKeys).toEqual(['th1', 'a1', 'tools-t1']);
  });

  it('leaves the newest turn open while the agent is still working', () => {
    const items = build([user('u1'), tool('t1', '/a'), agent('a1', 'one'), user('u2'), tool('t2', '/b'), agent('a2', 'two')]);
    expect(computeTurnFolds(items, { lastTurnLive: true }).map((fold) => fold.key)).toEqual(['fold-u1']);
    expect(computeTurnFolds(items, { lastTurnLive: false }).map((fold) => fold.key)).toEqual(['fold-u1', 'fold-u2']);
  });

  it("keeps Vicoa's own lines in view, and the answer before one", () => {
    const answer = agent('a1', 'The release goes out from the main branch. '.repeat(8));
    const items = build([
      user('u1'),
      tool('t1', '/a'),
      answer,
      agent('m1', 'Saved to memory: x', {
        message_metadata: { agent_memory: { action: 'remember', line: 'x', revision: 1, agent_profile_id: 'p1' } },
      }),
      agent('a2', 'I wrote that down.'),
    ]);
    expect(computeTurnFolds(items, { lastTurnLive: false })[0].hiddenKeys).toEqual(['tools-t1']);
  });

  it("does not take a scheduled run's result for the reply to an earlier prompt", () => {
    const report = { message_metadata: { agent_report: { session_id: 's1', title: 'PR check' } } };
    const items = build([
      user('u1'),
      tool('t1', '/a'),
      agent('a1', 'Done.'),
      agent('r1', 'Two PRs need you.', report),
      agent('r2', 'None need you.', report),
    ]);
    const [fold] = computeTurnFolds(items, { lastTurnLive: false });
    expect([fold.lastReplyKey, fold.hiddenKeys]).toEqual(['a1', ['tools-t1']]);
  });

  describe('a turn the user stopped', () => {
    const STOP = 'Stop current task. {"type":"control","setting":"interrupt"}';
    const MODEL = 'Change the model to opus. {"type":"control","setting":"model","value":"opus"}';
    const turn = () => [user('u1'), agent('a1', 'Looking.'), tool('t1', '/a'), agent('a2', 'Found it.'), tool('t2', '/b')];
    const interrupted = () => agent('i1', 'Interrupted · What should Claude do instead?');
    const foldsOf = (messages: MessageResponse[], lastTurnLive = false) =>
      computeTurnFolds(build(messages), { lastTurnLive });

    it('stays open from the press until the next prompt', () => {
      expect(foldsOf([...turn(), user('s1', STOP)], true)).toEqual([]);
      expect(foldsOf([...turn(), user('s1', STOP), interrupted()])).toEqual([]);
      const [fold] = foldsOf([...turn(), user('s1', STOP), interrupted(), user('u2')], true);
      expect(fold.key).toBe('fold-u1');
      expect(fold.hiddenKeys).toEqual(['tools-t1']);
    });

    it('stays open through a settings change', () => {
      expect(foldsOf([...turn(), user('s1', STOP), interrupted(), user('m1', MODEL)])).toEqual([]);
      expect(foldsOf([...turn(), user('m1', MODEL)], true)).toEqual([]);
    });

    it('goes back only as far as the last question the user answered', () => {
      const messages = [
        ...turn(),
        user('q1', 'Q: Which one?\nA: The first. {"type":"control","action":"persist_only"}'),
        agent('a3', 'Taking the first.'),
        tool('t3', '/c'),
        agent('a4', 'Nearly there.'),
        user('s1', STOP),
      ];
      expect(foldsOf(messages, true).map((fold) => fold.key)).toEqual(['fold-u1']);
    });

    it('leaves the turns before it folded', () => {
      const earlier = [user('u0'), tool('t0', '/z'), agent('a0', 'Done.')];
      expect(foldsOf([...earlier, ...turn(), user('s1', STOP), interrupted()]).map((fold) => fold.key)).toEqual([
        'fold-u0',
      ]);
    });
  });

  describe('a message steered into a running turn', () => {
    const steer = (id: string) =>
      agent(id, 'I will do that part.', {
        sender_type: 'user',
        message_metadata: { queue: { status: 'consumed', steered: true, consumed_at: at() } },
      });
    const hidden = (messages: MessageResponse[]) =>
      computeTurnFolds(build(messages), { lastTurnLive: false }).map((fold) => fold.hiddenKeys);
    const work = () => [
      user('u1'),
      agent('a1', 'Both are committed.'),
      thought('th1'),
      tool('t1', '/a'),
      agent('a2', 'Opening the browser.'),
    ];

    it('keeps the prose above it and the first reply below it', () => {
      expect(
        hidden([
          ...work(),
          steer('s1'),
          tool('t2', '/b'),
          agent('a3', 'OK, that part is yours.'),
          tool('t3', '/c'),
          agent('a4', 'Checking the draft.'),
          tool('t4', '/d'),
          agent('a5', 'Done.'),
        ]),
      ).toEqual([
        ['th1', 'tools-t1'],
        ['tools-t2', 'tools-t3', 'a4', 'tools-t4'],
      ]);
    });

    it('folds the prose of a turn that ended before the next prompt', () => {
      expect(hidden([...work(), user('u2'), agent('a3', 'Sure.')])).toEqual([['a1', 'th1', 'tools-t1']]);
    });
  });

  it('makes no fold for a turn that is only its reply, or that has no reply', () => {
    const items = build([user('u1'), agent('a1', 'Sure.'), user('u2'), tool('t1', '/a'), tool('t2', '/b')]);
    expect(computeTurnFolds(items, { lastTurnLive: false })).toEqual([]);
  });

  it('keeps work after the last reply on screen', () => {
    const items = build([user('u1'), tool('t1', '/a'), agent('a1', 'Answer.'), tool('t2', '/b')]);
    const [fold] = computeTurnFolds(items, { lastTurnLive: false });
    expect(fold.hiddenKeys).toEqual(['tools-t1']);
  });

  it('never hides a message that asked the user something', () => {
    const items = build([
      user('u1'),
      tool('t1', '/a'),
      agent('p1', 'May I run `rm -rf build`?', { requires_user_input: true }),
      tool('t2', '/b'),
      agent('a1', 'Cleaned.'),
    ]);
    const [fold] = computeTurnFolds(items, { lastTurnLive: false });
    expect(fold.hiddenKeys).toEqual(['tools-t1', 'tools-t2']);
  });

  describe('an answer followed by a short closing remark', () => {
    const answer = agent('answer', 'The cookie expires before the refresh call runs. '.repeat(6));
    const hidden = (...messages: MessageResponse[]) => {
      const turn = [user('u1'), tool('t0', '/a'), ...messages].map((message) => ({ ...message, created_at: at() }));
      return computeTurnFolds(build(turn), { lastTurnLive: false }).flatMap((fold) => fold.hiddenKeys);
    };

    it('stays on screen with the remark', () => {
      expect(hidden(answer, agent('end', 'Saved.'))).toEqual(['tools-t0']);
      expect(hidden(answer, thought('th1'), tool('t1', '/b'), agent('end', 'Saved.'))).toEqual([
        'tools-t0',
        'th1',
        'tools-t1',
      ]);
    });

    it('is found past a short note between the two', () => {
      expect(hidden(answer, tool('t1', '/b'), agent('note', 'Saving it.'), tool('t2', '/c'), agent('end', 'Saved.'))).toEqual([
        'tools-t0',
        'tools-t1',
        'note',
        'tools-t2',
      ]);
    });

    it('counts a Chinese answer by what it says, not by its characters', () => {
      const chinese = agent('answer', '登录状态在刷新请求之前就过期了，所以用户会被登出。'.repeat(4));
      expect(hidden(chinese, tool('t1', '/b'), agent('end', '已保存。'))).toEqual(['tools-t0', 'tools-t1']);
    });

    it('stays through three tool calls and folds after a fourth', () => {
      const work = [tool('t1', '/b'), tool('t2', '/c'), tool('t3', '/d')];
      const end = agent('end', 'Fixed.');
      expect(hidden(answer, ...work, end)).toEqual(['tools-t0', 'tools-t1']);
      expect(hidden(answer, ...work, tool('t4', '/e'), end)).toEqual(['tools-t0', 'answer', 'tools-t1']);
    });

    it('folds when the last reply is an answer of its own', () => {
      const summary = agent('end', 'Logins now survive the refresh, and the test covers it. '.repeat(6));
      expect(hidden(answer, tool('t1', '/b'), summary)).toEqual(['tools-t0', 'answer', 'tools-t1']);
    });

    it('does not mistake a progress note for one', () => {
      expect(hidden(agent('note', 'Looking at how the session cookie is set.'), agent('end', 'Done.'))).toEqual([
        'tools-t0',
        'note',
      ]);
    });
  });

  it('measures from the prompt to the last reply', () => {
    const items = build([user('u1'), tool('t1', '/a'), agent('a1', 'Done.', {}, 64)]);
    const [fold] = computeTurnFolds(items, { lastTurnLive: false });
    expect(fold.durationMs).toBe(65_000);
  });

  it('measures a queued prompt from when the agent took it up', () => {
    const typed = user('u1');
    const takenUp = new Date(Date.parse(typed.created_at) + 30_000).toISOString();
    const prompt = { ...typed, message_metadata: { queue: { status: 'consumed', consumed_at: takenUp } } };
    const items = build([prompt, agent('t1', 'Using tool: **Read** - `/a`', {}, 40), agent('a1', 'Done.', {}, 25)]);
    const [fold] = computeTurnFolds(items, { lastTurnLive: false });
    expect(fold.durationMs).toBe(35_000);
  });

  it('folds nothing before the first prompt', () => {
    const items = build([tool('t1', '/a'), agent('a1', 'Earlier reply.'), user('u1'), agent('a2', 'Hi.')]);
    expect(computeTurnFolds(items, { lastTurnLive: false })).toEqual([]);
  });
});

describe('applyTurnFolds', () => {
  const messages = () => [user('u1'), thought('th1'), tool('t1', '/a'), agent('a2', 'Done.')];

  it('puts the header after the prompt and drops the hidden rows while shut', () => {
    const items = build(messages());
    const rows = applyTurnFolds(items, computeTurnFolds(items, { lastTurnLive: false }), new Set());
    expect(keysOf(rows)).toEqual(['u1', 'fold-u1', 'a2']);
    const header = rows.find((row) => row.type === 'work-fold');
    expect(header?.type === 'work-fold' && header.expanded).toBe(false);
  });

  it('shows the hidden rows under the header, marked, once opened', () => {
    const items = build(messages());
    const rows = applyTurnFolds(items, computeTurnFolds(items, { lastTurnLive: false }), new Set(['fold-u1']));
    expect(keysOf(rows)).toEqual(['u1', 'fold-u1', 'th1', 'tools-t1', 'a2']);
    const marked = rows.filter((row) => 'inFold' in row && row.inFold).map((row) => row.key);
    expect(marked).toEqual(['th1', 'tools-t1']);
  });

  it('returns the rows untouched when nothing folds', () => {
    const items = build([user('u1'), agent('a1', 'Hi.')]);
    expect(applyTurnFolds(items, [], new Set())).toBe(items);
  });
});

describe('formatWorkDuration', () => {
  it.each([
    [850, '0.9s'],
    [4_200, '4.2s'],
    [42_000, '42s'],
    [65_000, '1m 5s'],
    [120_000, '2m'],
    [3_723_000, '1h 2m'],
    [7_200_000, '2h'],
  ])('%i ms reads %s', (ms, label) => {
    expect(formatWorkDuration(ms)).toBe(label);
  });
});
