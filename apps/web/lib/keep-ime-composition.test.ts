import { Schema } from '@tiptap/pm/model';
import { EditorState, TextSelection, type Transaction } from '@tiptap/pm/state';
import { describe, expect, it } from 'vitest';

import { keepImeCompositionPlugin } from './keep-ime-composition';

const schema = new Schema({
  nodes: { doc: { content: 'paragraph+' }, paragraph: { content: 'text*' }, text: {} },
});

function applied(composing: boolean, build: (state: EditorState) => Transaction): boolean {
  const state = EditorState.create({
    doc: schema.node('doc', null, [schema.node('paragraph', null, [schema.text('zhong we')])]),
    plugins: [keepImeCompositionPlugin(() => composing)],
  });
  return state.applyTransaction(build(state)).transactions.length > 0;
}

describe('keepImeCompositionPlugin', () => {
  it('drops a transaction that changes nothing while composing', () => {
    expect(applied(true, (state) => state.tr)).toBe(false);
  });

  it('lets it through otherwise', () => {
    expect(applied(false, (state) => state.tr)).toBe(true);
  });

  it('lets through what does change something while composing', () => {
    expect(applied(true, (state) => state.tr.delete(8, 9))).toBe(true);
    expect(applied(true, (state) => state.tr.setSelection(TextSelection.atEnd(state.doc)))).toBe(true);
    expect(applied(true, (state) => state.tr.setMeta('composition', 1))).toBe(true);
  });
});
