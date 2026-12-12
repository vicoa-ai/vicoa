import { describe, expect, it } from 'vitest';
import {
  activeReferences,
  addReference,
  buildReferenceBlock,
  candidateToComposerReference,
  CHIP_MASK,
  composeOutgoingMessage,
  detectReferenceQuery,
  detectTriggerToken,
  referencedTaskIds,
  replaceTokenWith,
  replaceTriggerToken,
  type ComposerReference,
} from './composer-references';
import { referenceLinkMarkdown } from './reference-links';

const TASK_ID = '0b6f5d7e-1c2a-4f3b-9d8e-7a6b5c4d3e2f';
const SESSION_ID = '1c7a6e8f-2d3b-4a4c-8e9f-8b7c6d5e4f3a';

function ref(over: Partial<ComposerReference> = {}): ComposerReference {
  return {
    kind: 'task',
    id: 'task-1',
    token: 'VIC-42',
    label: 'Fix the diff editor',
    context: 'Task VIC-42 — Fix the diff editor',
    ...over,
  };
}

describe('detectTriggerToken', () => {
  it('finds the token the caret is inside', () => {
    const text = 'look at #VIC';
    expect(detectTriggerToken(text, text.length, '#')).toEqual({
      start: 8,
      end: 12,
      query: 'VIC',
    });
  });

  it('opens on a bare trigger', () => {
    expect(detectTriggerToken('#', 1, '#')).toEqual({ start: 0, end: 1, query: '' });
  });

  it('ignores a trigger glued to the previous word', () => {
    expect(detectTriggerToken('issue#42', 8, '#')).toBeNull();
  });

  it('ignores a token the caret has moved past', () => {
    const text = '#VIC-42 and then some more';
    expect(detectTriggerToken(text, text.length, '#')).toBeNull();
  });

  it('picks the token the caret is in, not the last one in the text', () => {
    const text = '#one #two';
    // Caret just after "#one".
    expect(detectTriggerToken(text, 4, '#')?.query).toBe('one');
  });

  it('lets @ and # claim different tokens in the same line', () => {
    const text = '@src/app.ts #VIC';
    expect(detectTriggerToken(text, text.length, '@')).toBeNull();
    expect(detectTriggerToken(text, text.length, '#')?.query).toBe('VIC');
  });
});

describe('replaceTriggerToken', () => {
  it('replaces the partial token and adds a trailing space', () => {
    const text = 'look at #VIC';
    const token = detectTriggerToken(text, text.length, '#')!;
    expect(replaceTriggerToken(text, token, '#', 'VIC-42')).toEqual({
      text: 'look at #VIC-42 ',
      cursor: 16,
    });
  });

  it('keeps the text that follows and does not double the space', () => {
    const text = 'see #VI next';
    const token = detectTriggerToken(text, 7, '#')!;
    expect(replaceTriggerToken(text, token, '#', 'VIC-42').text).toBe(
      'see #VIC-42 next',
    );
  });
});

describe('addReference', () => {
  it('replaces what was known about the same item', () => {
    const line = ref({ context: 'Task "Fix the diff editor"' });
    const full = ref({ context: 'Task VIC-42: Fix the diff editor\n…' });
    expect(addReference([line], full)).toEqual([full]);
  });

  it('keeps two items whose tokens happen to match', () => {
    const first = ref({ id: 'a', token: 'fix-the-bug' });
    const second = ref({ kind: 'session', id: 'b', token: 'fix-the-bug' });
    expect(addReference([first], second)).toEqual([first, second]);
  });
});

describe('activeReferences', () => {
  const task = ref({ id: TASK_ID });
  const taskLink = referenceLinkMarkdown('task', TASK_ID, '#VIC-42');
  const sessionLink = referenceLinkMarkdown('session', SESSION_ID, '#zesty-quartz');

  it('reads each linked item once, in the order written, with what is known about it', () => {
    expect(activeReferences([task], `${taskLink} then ${taskLink}`)).toEqual([task]);
  });

  it('names an item nothing was fetched for by its link', () => {
    expect(activeReferences([task], `${sessionLink} and ${taskLink}`)).toEqual([
      {
        kind: 'session',
        id: SESSION_ID,
        token: 'zesty-quartz',
        label: '#zesty-quartz',
        context: `Session #zesty-quartz\nid: ${SESSION_ID}`,
      },
      task,
    ]);
  });

  it('drops a reference whose chip the user deleted', () => {
    expect(activeReferences([task], 'work on it please')).toEqual([]);
  });

  it('does not count a bare token, which names nothing', () => {
    expect(activeReferences([task], 'see #VIC-42')).toEqual([]);
  });
});

describe('detectReferenceQuery', () => {
  it('reads a title by its words, up to the caret', () => {
    const text = 'look at #fix the diff';
    expect(detectReferenceQuery(text, text.length)).toEqual({ start: 8, end: text.length, query: 'fix the diff' });
  });

  it('stops at the caret, leaving the words after it alone', () => {
    expect(detectReferenceQuery('#fix the diff', 4)?.query).toBe('fix');
  });

  it('opens on a bare #', () => {
    expect(detectReferenceQuery('#', 1)).toEqual({ start: 0, end: 1, query: '' });
  });

  it('needs the # to start a word', () => {
    expect(detectReferenceQuery('issue#42 is', 11)).toBeNull();
  });

  it('is not a heading', () => {
    expect(detectReferenceQuery('# Heading', 9)).toBeNull();
  });

  it('never reaches across a line break or a chip', () => {
    expect(detectReferenceQuery('#fix\nmore', 9)).toBeNull();
    expect(detectReferenceQuery(`#fix ${CHIP_MASK.repeat(3)} more`, 13)).toBeNull();
  });

  it('gives up on a # far behind the caret', () => {
    const text = `#${'word '.repeat(20)}`;
    expect(detectReferenceQuery(text, text.length)).toBeNull();
  });
});

describe('buildReferenceBlock', () => {
  it('joins each reference block under one header', () => {
    const block = buildReferenceBlock([
      ref({ context: 'Task VIC-42 — Fix it' }),
      ref({ kind: 'session', id: 's', token: 'z', context: 'Session "z"' }),
    ]);
    expect(block).toBe(
      'Referenced with # in Vicoa:\n\nTask VIC-42 — Fix it\n\nSession "z"',
    );
  });

  it('is empty when every expansion failed', () => {
    expect(buildReferenceBlock([ref({ context: '' })])).toBe('');
  });
});

describe('composeOutgoingMessage', () => {
  it('appends the block after the typed text', () => {
    expect(composeOutgoingMessage('continue #VIC-42', [ref()])).toBe(
      'continue #VIC-42\n\n---\nReferenced with # in Vicoa:\n\nTask VIC-42 — Fix the diff editor',
    );
  });

  it('leaves the message untouched when nothing is referenced', () => {
    expect(composeOutgoingMessage('plain text', [])).toBe('plain text');
  });
});

describe('referencedTaskIds', () => {
  it('lists every referenced task in the order typed, sessions and automations aside', () => {
    const refs = [
      ref({ kind: 'session', id: 's', token: 'z' }),
      ref({ id: 'task-b', token: 'VIC-43' }),
      ref({ id: 'task-a', token: 'VIC-42' }),
      ref({ kind: 'automation', id: 'x' }),
    ];
    expect(referencedTaskIds(refs)).toEqual(['task-b', 'task-a']);
  });

  it('names a task once however often it was picked', () => {
    expect(referencedTaskIds([ref({ id: 'task-a' }), ref({ id: 'task-a' })])).toEqual(['task-a']);
  });

  it('is empty when no task was referenced', () => {
    expect(referencedTaskIds([ref({ kind: 'automation', id: 'x' })])).toEqual([]);
  });
});

describe('candidateToComposerReference', () => {
  it('stands in for the expansion until (or unless) it arrives', () => {
    const composed = candidateToComposerReference({
      kind: 'task',
      id: 'task-1',
      label: 'Fix the diff editor',
      token: 'VIC-42',
      meta: 'Vicoa',
      project: null,
      identifier: 'VIC-42',
      status: 'in_progress',
    });
    expect(composed.token).toBe('VIC-42');
    expect(composed.context).toBe('Task "Fix the diff editor"\nVicoa · id: task-1');
    // A send in the fetch window still carries something resolvable.
    expect(buildReferenceBlock([composed])).toContain('id: task-1');
  });
});

describe('replaceTokenWith', () => {
  it('writes the given text in place of the token, then a space', () => {
    const text = 'blocked by #VI';
    const token = detectTriggerToken(text, text.length, '#')!;
    const link = '[#VIC-42](/dashboard/tasks/x)';
    expect(replaceTokenWith(text, token, link)).toEqual({
      text: `blocked by ${link} `,
      cursor: 11 + link.length + 1,
    });
  });
});
