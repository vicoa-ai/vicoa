import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';

export function keepImeCompositionPlugin(isComposing: () => boolean): Plugin {
  return new Plugin({
    filterTransaction: (tr) =>
      !isComposing() || tr.docChanged || tr.selectionSet || tr.storedMarksSet || !tr.isGeneric,
  });
}

/**
 * prosemirror-view replays an IME's deletion (Backspace in Pinyin) as a
 * Backspace key, and Tiptap's keymap dispatches a transaction even when no
 * command applies. Drawing that empty transaction puts the old selection back
 * over the edited text, which ends the composition.
 */
export const KeepImeComposition = Extension.create({
  name: 'keepImeComposition',
  addProseMirrorPlugins() {
    const { editor } = this;
    return [keepImeCompositionPlugin(() => editor.view.composing)];
  },
});
