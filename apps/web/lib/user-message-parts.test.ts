import { describe, expect, it, test } from 'vitest';
import { appendAnnotations, createAnnotation } from './chat-annotations';
import { composeOutgoingMessage, type ComposerReference } from './composer-references';
import {
  fileMentionText,
  parsePassages,
  parseUserBody,
  parseUserMessage,
  userMessageBody,
  userMessageSearchText,
  withoutReferenceDetails,
} from './user-message-parts';

const TASK_ID = '11111111-2222-4333-8444-555555555555';
const SESSION_ID = '66666666-7777-4888-9999-aaaaaaaaaaaa';

const taskRef: ComposerReference = {
  kind: 'task',
  id: TASK_ID,
  token: 'VIC-42',
  label: 'Fix the diff editor',
  context: `Task VIC-42: Fix the diff editor\nstatus: todo · id: ${TASK_ID}`,
};
const sessionRef: ComposerReference = {
  kind: 'session',
  id: SESSION_ID,
  token: 'review-the-sidebar',
  label: 'Review the sidebar',
  context: `Session "Review the sidebar"\nagent: claude · id: ${SESSION_ID}`,
};

describe('parseUserMessage', () => {
  test('a reference link becomes a chip and the details block is left out', () => {
    const sent = composeOutgoingMessage(`look at [#VIC-42](/dashboard/tasks/${TASK_ID}) please`, [taskRef]);
    const parsed = parseUserMessage(sent);
    expect(parsed.body).toEqual([
      { kind: 'text', text: 'look at ' },
      {
        kind: 'reference',
        ref: { kind: 'task', id: TASK_ID },
        label: '#VIC-42',
        raw: `[#VIC-42](/dashboard/tasks/${TASK_ID})`,
      },
      { kind: 'text', text: ' please' },
    ]);
    expect(parsed.passages).toEqual([]);
  });

  test('a message sent before references were links still finds them by token', () => {
    const sent = composeOutgoingMessage('compare #VIC-42 with #review-the-sidebar.', [taskRef, sessionRef]);
    const kinds = parseUserMessage(sent).body.map((p) => (p.kind === 'reference' ? p.ref : p.kind));
    expect(kinds).toEqual([
      'text',
      { kind: 'task', id: TASK_ID },
      'text',
      { kind: 'session', id: SESSION_ID },
      'text',
    ]);
  });

  test('a # with no details behind it stays text', () => {
    expect(parseUserMessage('ship #VIC-42 today').body).toEqual([{ kind: 'text', text: 'ship #VIC-42 today' }]);
  });

  test('passages and references come off in order', () => {
    const withPassage = appendAnnotations('what about this?', [
      { ...createAnnotation('line one\nline two'), comment: 'too long' },
      createAnnotation('another'),
    ]);
    const parsed = parseUserMessage(composeOutgoingMessage(withPassage, [taskRef]));
    expect(parsed.body).toEqual([{ kind: 'text', text: 'what about this?' }]);
    expect(parsed.passages).toEqual([
      { quote: 'line one\nline two', comment: 'too long' },
      { quote: 'another', comment: '' },
    ]);
  });

  test('a message that is only reference details shows them', () => {
    const sent = composeOutgoingMessage('', [taskRef]);
    expect(parseUserMessage(sent)).toEqual({ body: [{ kind: 'text', text: sent }], passages: [] });
  });

  test('only passages, nothing typed', () => {
    const parsed = parseUserMessage(appendAnnotations('', [createAnnotation('just this')]));
    expect(parsed.body).toEqual([]);
    expect(parsed.passages).toEqual([{ quote: 'just this', comment: '' }]);
  });

  test('a rule the person typed stays in the message', () => {
    const text = 'first\n\n---\nsecond';
    expect(parseUserMessage(text).body).toEqual([{ kind: 'text', text }]);
  });

  test('userMessageBody keeps only what was typed', () => {
    const sent = composeOutgoingMessage(appendAnnotations('hi', [createAnnotation('q')]), [taskRef]);
    expect(userMessageBody(sent)).toBe('hi');
  });
});

describe('withoutReferenceDetails', () => {
  test('leaves the typed text and the passages as sent', () => {
    const typed = appendAnnotations(`fix [#VIC-42](/dashboard/tasks/${TASK_ID})`, [createAnnotation('q')]);
    expect(withoutReferenceDetails(composeOutgoingMessage(typed, [taskRef, sessionRef]))).toBe(typed);
  });

  test('a message without references, or with nothing else, is unchanged', () => {
    expect(withoutReferenceDetails('first\n\n---\nsecond')).toBe('first\n\n---\nsecond');
    const onlyDetails = composeOutgoingMessage('', [taskRef]);
    expect(withoutReferenceDetails(onlyDetails)).toBe(onlyDetails);
  });
});

describe('userMessageSearchText', () => {
  const text = userMessageSearchText(
    composeOutgoingMessage(`look at [#VIC-42](/dashboard/tasks/${TASK_ID})`, [taskRef, sessionRef]),
  );

  test('finds what was typed and the titles on the chips', () => {
    expect(text).toContain('look at');
    expect(text).toContain('Fix the diff editor');
    expect(text).toContain('Review the sidebar');
  });

  test('does not find the rest of the details', () => {
    expect(text).not.toContain('status: todo');
    expect(text).not.toContain('agent: claude');
    expect(text).not.toContain('Referenced with');
  });
});

describe('parseUserBody files', () => {
  test('@ paths become file chips, a folder keeps its slash as `dir`', () => {
    expect(parseUserBody('read @src/a.ts and @shots/, then @"My Docs/report.md".')).toEqual([
      { kind: 'text', text: 'read ' },
      { kind: 'file', path: 'src/a.ts', dir: false, raw: '@src/a.ts' },
      { kind: 'text', text: ' and ' },
      { kind: 'file', path: 'shots', dir: true, raw: '@shots/' },
      { kind: 'text', text: ', then ' },
      { kind: 'file', path: 'My Docs/report.md', dir: false, raw: '@"My Docs/report.md"' },
      { kind: 'text', text: '.' },
    ]);
  });

  test('an email address or a plain @name is not a file', () => {
    expect(parseUserBody('mail a@b.com or ask @nick')).toEqual([
      { kind: 'text', text: 'mail a@b.com or ask @nick' },
    ]);
  });
});

describe('parsePassages', () => {
  test('multi-line comments', () => {
    expect(parsePassages('1. > quoted\n   Comment: first\n   second')).toEqual([
      { quote: 'quoted', comment: 'first\nsecond' },
    ]);
  });
});

describe('fileMentionText', () => {
  it('writes a plain path bare, and a folder with its slash', () => {
    expect(fileMentionText('src/app.ts')).toBe('@src/app.ts');
    expect(fileMentionText('docs/screenshots/')).toBe('@docs/screenshots/');
  });

  it('quotes a path the bare form would not read back as', () => {
    expect(fileMentionText('My Docs/plan.md')).toBe('@"My Docs/plan.md"');
    expect(fileMentionText('LICENSE')).toBe('@LICENSE');
    expect(fileMentionText('notes')).toBe('@"notes"');
    expect(fileMentionText('notes/a "b".md')).toBe('@"notes/a \\"b\\".md"');
  });

  it('reads back as the same file, whichever form it took', () => {
    for (const path of ['src/app.ts', 'My Docs/plan.md', 'notes', 'notes/a "b".md']) {
      const parts = parseUserBody(`see ${fileMentionText(path)} now`);
      expect(parts[1]).toMatchObject({ kind: 'file', path, dir: false });
    }
    expect(parseUserBody(fileMentionText('docs/shots/'))[0]).toMatchObject({ kind: 'file', path: 'docs/shots', dir: true });
  });
});

describe('passages after the transcript collapsed their indent', () => {
  it('still reads them', () => {
    const sent = appendAnnotations('look', [{ ...createAnnotation('one\nmore'), comment: 'why' }]);
    const shown = sent.replace(/[ \t]{2,}/g, ' ');
    expect(parseUserMessage(shown).passages).toEqual([{ quote: 'one\nmore', comment: 'why' }]);
  });
});
