import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { describe, expect, it } from 'vitest';

import { CHIP_MASK } from '@/lib/composer-references';
import { referenceLinkMarkdown } from '@/lib/reference-links';

import {
  COMPOSER_STARTER_KIT,
  ComposerReferenceNode,
  FileMentionNode,
  docContent,
  docText,
  fragmentText,
  maskedDocText,
  offsetAt,
  posAt,
  textSlice,
} from './chip-doc';

const schema = getSchema([StarterKit.configure(COMPOSER_STARTER_KIT), ComposerReferenceNode, FileMentionNode]);
const TASK_ID = '0b6f5d7e-1c2a-4f3b-9d8e-7a6b5c4d3e2f';
const LINK = referenceLinkMarkdown('task', TASK_ID, '#VIC-42');

function doc(value: string) {
  return schema.nodeFromJSON(docContent(value));
}

describe('docContent', () => {
  it('makes a chip of each reference link and file mention', () => {
    const line = doc(`fix ${LINK} in @src/app.ts now`).firstChild;
    const kinds: string[] = [];
    line?.forEach((node) => kinds.push(node.type.name));
    expect(kinds).toEqual(['text', 'reference', 'text', 'fileMention', 'text']);
  });

  it('leaves a bare #token and a typed handle as text', () => {
    const line = doc('see #VIC-42 and @nick').firstChild;
    expect(line?.childCount).toBe(1);
  });

  it('reads back as exactly what it was read from', () => {
    for (const value of [
      '',
      'one line',
      `first\n\n${LINK} third\n`,
      'quoted @"My Docs/plan.md", bare @src/ and @a.ts.',
    ]) {
      expect(docText(doc(value))).toBe(value);
    }
  });
});

describe('maskedDocText', () => {
  it('hides each chip behind as many mask characters as it has', () => {
    const value = `a ${LINK} @src/a.ts`;
    expect(maskedDocText(doc(value))).toBe(`a ${CHIP_MASK.repeat(LINK.length)} ${CHIP_MASK.repeat("@src/a.ts".length)}`);
  });
});

describe('offsets', () => {
  const value = `ab ${LINK}\ncd`;
  const d = doc(value);

  it('map a caret in text both ways', () => {
    // "ab |" is position 1 (paragraph start) + 3.
    expect(offsetAt(d, 4)).toBe(3);
    expect(posAt(d, 3)).toBe(4);
  });

  it('put a caret beside a chip at its first or last character', () => {
    expect(offsetAt(d, 5)).toBe(3 + LINK.length);
    expect(posAt(d, 3 + LINK.length)).toBe(5);
  });

  it('snap an offset inside a chip to its nearer side', () => {
    expect(posAt(d, 4)).toBe(4);
    expect(posAt(d, 2 + LINK.length)).toBe(5);
  });

  it('count the line break between paragraphs', () => {
    const secondLine = 3 + LINK.length + 1;
    // The first paragraph holds positions 1-5 and closes at 6; the second's
    // text starts at 7.
    expect(posAt(d, secondLine)).toBe(7);
    expect(offsetAt(d, 7)).toBe(secondLine);
    expect(offsetAt(d, 9)).toBe(value.length);
  });

  it('clamp past the end', () => {
    expect(posAt(d, 999)).toBe(9);
  });
});

describe('textSlice', () => {
  it('reads back as the text it was made from', () => {
    const text = `one ${LINK}\ntwo @src/a.ts`;
    expect(fragmentText(textSlice(schema, text).content)).toBe(text);
  });
});
