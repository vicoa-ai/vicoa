import { describe, expect, it } from 'vitest';
import type { MessageResponse } from '@/lib/backend-api';
import { groupMessagesByDate } from '@/lib/message-grouping';
import { buildTranscriptItems, orderTranscriptMessages } from './session-transcript';
import { computeTurnFiles } from './turn-files';
import { computeTurnFolds } from './turn-folds';

let clock = 0;
const agent = (id: string, content: string, extra: Partial<MessageResponse> = {}): MessageResponse => ({
  id,
  content,
  sender_type: 'agent',
  created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, (clock += 1))).toISOString(),
  requires_user_input: false,
  message_metadata: null,
  ...extra,
});
const user = (id: string) => agent(id, 'go', { sender_type: 'user' });
const edit = (id: string, path: string, extra: Partial<MessageResponse> = {}) =>
  agent(id, `Using tool: **Edit** - \`${path}\`\n\n\`\`\`diff\n- old\n+ new\n\`\`\``, extra);
const read = (id: string, path: string) => agent(id, `Using tool: **Read** - \`${path}\``);

function filesOf(messages: MessageResponse[], lastTurnLive = false) {
  const items = buildTranscriptItems(groupMessagesByDate(orderTranscriptMessages(messages)), {
    agentTypeName: 'claude code',
  });
  const files = computeTurnFiles(items, computeTurnFolds(items, { lastTurnLive }), () => 'claude', {
    cwd: '/repo',
    homeDir: null,
  });
  return [...files].map(([reply, changed]) => [reply, changed.map((file) => `${file.fileName} ${file.diffStat}`)]);
}

describe('computeTurnFiles', () => {
  it('lists what a turn changed on its last reply, one entry per file', () => {
    expect(
      filesOf([
        user('u1'),
        read('r1', '/repo/a.ts'),
        edit('e1', '/repo/a.ts'),
        agent('a1', 'Now the other one.'),
        edit('e2', 'b.ts'),
        edit('e3', 'a.ts'),
        agent('a2', 'Done.'),
      ]),
    ).toEqual([['a2', ['a.ts +2 -2', 'b.ts +1 -1']]]);
  });

  it('keeps each turn to its own files, and leaves out a turn that changed none', () => {
    expect(
      filesOf([
        user('u1'),
        edit('e1', '/repo/a.ts'),
        agent('a1', 'Done.'),
        user('u2'),
        read('r1', '/repo/a.ts'),
        agent('a2', 'It says new.'),
        user('u3'),
        edit('e2', '/repo/c.ts'),
        agent('a3', 'Done.'),
      ]),
    ).toEqual([
      ['a1', ['a.ts +1 -1']],
      ['a3', ['c.ts +1 -1']],
    ]);
  });

  it('waits for a running turn to finish', () => {
    const turn = [user('u1'), edit('e1', '/repo/a.ts'), agent('a1', 'One down.')];
    expect(filesOf(turn, true)).toEqual([]);
    expect(filesOf(turn)).toEqual([['a1', ['a.ts +1 -1']]]);
  });

  it('counts what a sub-agent changed, but not what it only asked to change', () => {
    const subagent = { message_metadata: { subagent: { tool_use_id: 't1', subagent_type: 'general' } } };
    expect(
      filesOf([
        user('u1'),
        edit('p1', '/repo/asked.ts', { ...subagent, requires_user_input: true }),
        edit('e1', '/repo/a.ts', subagent),
        agent('a1', 'Done.'),
      ]),
    ).toEqual([['a1', ['a.ts +1 -1']]]);
  });
});
