'use client';

// A plain-text field that draws `#` references and `@` files as chips, and
// otherwise behaves as a <textarea> does for the code around it: a string
// value, string offsets for the caret, and the keyboard and paste events.

import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { Extension } from '@tiptap/core';
import { Placeholder } from '@tiptap/extensions';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import {
  EditorContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditor,
  type ReactNodeViewProps,
} from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';

import { FileRefLabel } from '@/components/dashboard/file-chip';
import { PathTooltip } from '@/components/dashboard/inline-ref';
import { ReferenceNodeView } from '@/components/rich-markdown/reference-node-view';
import { KeepImeComposition } from '@/lib/keep-ime-composition';
import { droppedMention, isMentionDrag, spacedMention } from '@/lib/mention-drag';
import { cn } from '@/lib/utils';

import {
  COMPOSER_STARTER_KIT,
  ComposerReferenceNode,
  FileMentionNode,
  docContent,
  docText,
  fragmentText,
  isChip,
  maskedDocText,
  offsetAt,
  posAt,
  textSlice,
} from './chip-doc';
import './chip-textarea.css';

export interface ChipTextareaHandle {
  focus(): void;
  blur(): void;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  setSelectionRange(start: number, end: number): void;
  /** Put `text` in place of `[from, to)`, its references and files drawn as
   *  chips, and the caret after it. */
  replaceRange(from: number, to: number, text: string): void;
  /** The value with each chip's characters masked (lib/composer-references
   *  `CHIP_MASK`), for finding the `@` or `#` being typed. */
  maskedValue(): string;
  /** Where the caret is on screen, to place a panel beside it. */
  caretRect(): { top: number; bottom: number } | null;
}

export interface ChipTextareaProps {
  value: string;
  onChange: (value: string) => void;
  /** Called before the field acts on a key; `preventDefault()` claims it. */
  onKeyDown?: (event: KeyboardEvent) => void;
  /** Called before a paste lands; `preventDefault()` claims it. */
  onPaste?: (event: ClipboardEvent) => void;
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  /** Classes for the editable element: padding here is still a place to
   *  click into. */
  className?: string;
}

function FileMentionView({ node }: ReactNodeViewProps) {
  const attr: unknown = node.attrs.path;
  const path = typeof attr === 'string' ? attr : '';
  const dir = node.attrs.dir === true;
  return (
    <NodeViewWrapper as="span">
      <PathTooltip path={dir ? `${path}/` : path}>
        <span>
          <FileRefLabel path={path} dir={dir} />
        </span>
      </PathTooltip>
    </NodeViewWrapper>
  );
}

const ReferenceChipNode = ComposerReferenceNode.extend({
  addNodeView() {
    return ReactNodeViewRenderer(ReferenceNodeView, {
      // The reference is a link that opens the item; ProseMirror would otherwise
      // take the press to place the caret and the click would never land.
      stopEvent: ({ event }) => /^(mouse|pointer|click|auxclick)/.test(event.type),
    });
  },
});

const FileChipNode = FileMentionNode.extend({
  addNodeView() {
    return ReactNodeViewRenderer(FileMentionView);
  },
});

/** Where a reference or file dragged out of a chat goes in: the text
 *  position nearest the pointer, never between two lines. */
function mentionDropPos(view: EditorView, event: DragEvent): number | null {
  const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
  return hit ? TextSelection.near(view.state.doc.resolve(hit.pos)).from : null;
}

const dropCaretKey = new PluginKey<number | null>('mentionDropCaret');

function showDropCaret(view: EditorView, pos: number | null): void {
  if (dropCaretKey.getState(view.state) !== pos) view.dispatch(view.state.tr.setMeta(dropCaretKey, pos));
}

function dropCaret(): HTMLElement {
  const caret = document.createElement('span');
  caret.className = 'chip-textarea-drop-caret';
  return caret;
}

/** A caret at `mentionDropPos` while a mention is dragged over the text.
 *  Files from the computer get none: they attach wherever they drop. */
const MentionDropCaret = Extension.create({
  name: 'mentionDropCaret',
  addProseMirrorPlugins() {
    return [
      new Plugin<number | null>({
        key: dropCaretKey,
        state: {
          init: () => null,
          apply: (tr, pos) => {
            const next: unknown = tr.getMeta(dropCaretKey);
            if (next === null || typeof next === 'number') return next;
            return pos === null ? null : tr.mapping.map(pos);
          },
        },
        props: {
          decorations: (state) => {
            const pos = dropCaretKey.getState(state);
            return pos == null ? null : DecorationSet.create(state.doc, [Decoration.widget(pos, dropCaret, { key: 'drop-caret' })]);
          },
          handleDOMEvents: {
            dragover: (view, event) => {
              showDropCaret(view, view.editable && isMentionDrag(event.dataTransfer) ? mentionDropPos(view, event) : null);
              return false;
            },
            dragleave: (view, event) => {
              const into = event.relatedTarget;
              if (!(into instanceof Node && view.dom.contains(into))) showDropCaret(view, null);
              return false;
            },
            drop: (view) => {
              showDropCaret(view, null);
              return false;
            },
          },
        },
        // A drag cancelled over the text, or let go elsewhere, ends here.
        view: (view) => {
          const clear = () => showDropCaret(view, null);
          window.addEventListener('dragend', clear);
          window.addEventListener('drop', clear);
          return {
            destroy: () => {
              window.removeEventListener('dragend', clear);
              window.removeEventListener('drop', clear);
            },
          };
        },
      }),
    ];
  },
});

/** Shift+Enter starts a new line, since the caller takes Enter to send. */
const ChipKeys = Extension.create({
  name: 'chipKeys',
  priority: 1000,
  addKeyboardShortcuts() {
    const removeBeside = (side: -1 | 1) => () => {
      const { state, view } = this.editor;
      if (!state.selection.empty) return false;
      const $caret = state.selection.$from;
      const node = side < 0 ? $caret.nodeBefore : $caret.nodeAfter;
      if (!node || !isChip(node)) return false;
      const from = side < 0 ? $caret.pos - node.nodeSize : $caret.pos;
      view.dispatch(state.tr.delete(from, from + node.nodeSize).scrollIntoView());
      return true;
    };
    return {
      Backspace: removeBeside(-1),
      Delete: removeBeside(1),
      'Shift-Enter': () => this.editor.commands.splitBlock(),
    };
  },
});

export function appendMention(field: ChipTextareaHandle, text: string): void {
  const value = field.maskedValue();
  field.replaceRange(value.length, value.length, spacedMention(text, value, ''));
}

export const ChipTextarea = forwardRef<ChipTextareaHandle, ChipTextareaProps>(function ChipTextarea(
  { value, onChange, onKeyDown, onPaste, placeholder = '', disabled = false, autoFocus = false, className },
  ref,
) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onKeyDownRef = useRef(onKeyDown);
  onKeyDownRef.current = onKeyDown;
  const onPasteRef = useRef(onPaste);
  onPasteRef.current = onPaste;
  const placeholderRef = useRef(placeholder);
  placeholderRef.current = placeholder;
  const classRef = useRef(className);
  classRef.current = className;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  // The last value the document reported or was given; a `value` that differs
  // came from outside (a restored draft, a cleared box).
  const heldRef = useRef(value);

  const [initialContent] = useState(() => docContent(value));
  const [extensions] = useState(() => [
    StarterKit.configure(COMPOSER_STARTER_KIT),
    MentionDropCaret,
    ReferenceChipNode,
    FileChipNode,
    ChipKeys,
    KeepImeComposition,
    // Read at draw time: callers change the hint (a closed session, offline).
    Placeholder.configure({ placeholder: () => placeholderRef.current, showOnlyWhenEditable: false }),
  ]);

  const editor = useEditor({
    // Rendered on the server too, where there is no document to edit.
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    extensions,
    content: initialContent,
    editable: !disabled,
    autofocus: autoFocus ? 'end' : false,
    editorProps: {
      // Read on every update, so a new class or `disabled` shows at once.
      attributes: () => ({
        class: cn('chip-textarea', classRef.current),
        role: 'textbox',
        'aria-multiline': 'true',
        ...(disabledRef.current ? { 'aria-disabled': 'true' } : {}),
      }),
      handleKeyDown: (_view, event) => {
        onKeyDownRef.current?.(event);
        return event.defaultPrevented;
      },
      handlePaste: (view, event) => {
        onPasteRef.current?.(event);
        if (event.defaultPrevented) return true;
        // Text only, so a page's formatting can't come in, and a copied chip
        // (its link or mention) comes back as a chip.
        const text = event.clipboardData?.getData('text/plain');
        if (!text) return false;
        view.dispatch(view.state.tr.replaceSelection(textSlice(view.state.schema, text)).scrollIntoView());
        return true;
      },
      clipboardTextSerializer: (slice) => fragmentText(slice.content),
      handleDrop: (view, event) => {
        const text = droppedMention(event.dataTransfer);
        const at = text && !disabledRef.current ? mentionDropPos(view, event) : null;
        if (!text || at === null) return false;
        event.preventDefault();
        const { state } = view;
        const value = docText(state.doc);
        const offset = offsetAt(state.doc, at);
        const inserted = spacedMention(text, value.slice(0, offset), value.slice(offset));
        const tr = state.tr.replace(at, at, textSlice(state.schema, inserted));
        tr.setSelection(TextSelection.near(tr.doc.resolve(tr.mapping.map(at, 1))));
        view.dispatch(tr.scrollIntoView());
        view.focus();
        return true;
      },
    },
    onCreate: ({ editor: created }) => {
      // As a textarea given a value: the caret waits at the end.
      created.view.dispatch(created.state.tr.setSelection(TextSelection.atEnd(created.state.doc)));
    },
    onUpdate: ({ editor: updated }) => {
      const next = docText(updated.state.doc);
      if (next === heldRef.current) return;
      heldRef.current = next;
      onChangeRef.current(next);
    },
  });

  useLayoutEffect(() => {
    if (!editor || value === heldRef.current) return;
    heldRef.current = value;
    const { state } = editor;
    const doc = state.schema.nodeFromJSON(docContent(value));
    const tr = state.tr.replaceWith(0, state.doc.content.size, doc.content);
    tr.setSelection(TextSelection.atEnd(tr.doc));
    // A restored or cleared box is not an edit to undo.
    if (!editor.isFocused || !value) tr.setMeta('addToHistory', false);
    editor.view.dispatch(tr);
  }, [editor, value]);

  useLayoutEffect(() => {
    if (editor && editor.isEditable === disabled) editor.setEditable(!disabled);
  }, [editor, disabled]);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => editor?.view.focus(),
      blur: () => editor?.view.dom.blur(),
      get selectionStart() {
        return editor ? offsetAt(editor.state.doc, editor.state.selection.from) : heldRef.current.length;
      },
      get selectionEnd() {
        return editor ? offsetAt(editor.state.doc, editor.state.selection.to) : heldRef.current.length;
      },
      setSelectionRange: (start, end) => {
        if (!editor) return;
        const { doc } = editor.state;
        const selection = TextSelection.create(doc, posAt(doc, start), posAt(doc, end));
        editor.view.dispatch(editor.state.tr.setSelection(selection).scrollIntoView());
      },
      replaceRange: (from, to, text) => {
        if (!editor) return;
        const { state } = editor;
        const end = posAt(state.doc, to);
        const tr = state.tr.replace(posAt(state.doc, from), end, textSlice(state.schema, text));
        tr.setSelection(TextSelection.near(tr.doc.resolve(tr.mapping.map(end, 1))));
        editor.view.dispatch(tr.scrollIntoView());
        editor.view.focus();
      },
      maskedValue: () => (editor ? maskedDocText(editor.state.doc) : heldRef.current),
      caretRect: () => {
        if (!editor) return null;
        const { top, bottom } = editor.view.coordsAtPos(editor.state.selection.head);
        return { top, bottom };
      },
    }),
    [editor],
  );

  if (!editor) {
    // Until the editor mounts (it is client-only): the same box, holding
    // the same text, so nothing moves when it takes over.
    return (
      <div className={cn('chip-textarea', className)} aria-disabled={disabled || undefined}>
        {value || <span className="chip-textarea-placeholder">{placeholder}</span>}
      </div>
    );
  }
  // `contents`: the editable element is laid out as the caller's child, so a
  // flex column can size it.
  return <EditorContent editor={editor} className="contents" />;
});
