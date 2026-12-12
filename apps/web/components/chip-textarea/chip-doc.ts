// The composer's document and the plain text it stands for. The value stays a
// string (what the draft store keeps, the slash menu and plugins edit, and the
// send carries); each `#` link and `@` mention is one atom that keeps the text
// it was read from, and offsets are into the string, as a textarea's are.

import { Node, type JSONContent } from '@tiptap/core';
import { Slice, type Fragment, type Node as PMNode, type Schema } from '@tiptap/pm/model';
import type { StarterKitOptions } from '@tiptap/starter-kit';

import { ReferenceNode } from '@/components/rich-markdown/reference-node';
import type { ReferenceKind } from '@/lib/backend-api';
import { CHIP_MASK } from '@/lib/composer-references';
import { referenceLinkMarkdown } from '@/lib/reference-links';
import { fileMentionText, parseUserBody, type UserMessagePart } from '@/lib/user-message-parts';

/** Lines of plain text: no marks, no other blocks, and so no input rules
 *  turning a typed `# ` or `**` into formatting. */
export const COMPOSER_STARTER_KIT: Partial<StarterKitOptions> = {
  blockquote: false,
  bold: false,
  bulletList: false,
  code: false,
  codeBlock: false,
  dropcursor: false,
  gapcursor: false,
  hardBreak: false,
  heading: false,
  horizontalRule: false,
  italic: false,
  link: false,
  listItem: false,
  listKeymap: false,
  orderedList: false,
  strike: false,
  trailingNode: false,
  underline: false,
};

export const FILE_MENTION = 'fileMention';
const REFERENCE = 'reference';

function stringAttr(node: PMNode, name: string): string {
  const value: unknown = node.attrs[name];
  return typeof value === 'string' ? value : '';
}

function referenceKind(value: unknown): ReferenceKind | null {
  return value === 'task' || value === 'session' || value === 'automation' ? value : null;
}

export function chipText(node: PMNode): string | null {
  const raw = stringAttr(node, 'raw');
  if (node.type.name === FILE_MENTION) {
    return raw || fileMentionText(`${stringAttr(node, 'path')}${node.attrs.dir === true ? '/' : ''}`);
  }
  if (node.type.name === REFERENCE) {
    if (raw) return raw;
    const kind = referenceKind(node.attrs.kind);
    return kind ? referenceLinkMarkdown(kind, stringAttr(node, 'id'), stringAttr(node, 'label')) : '';
  }
  return null;
}

export function isChip(node: PMNode): boolean {
  return node.type.name === FILE_MENTION || node.type.name === REFERENCE;
}

/** Not selectable, so an arrow key steps over it in one press rather than first
 *  picking it out. */
export const ComposerReferenceNode = ReferenceNode.extend({
  selectable: false,
  addAttributes() {
    return { ...this.parent?.(), raw: { default: '' } };
  },
  renderText({ node }) {
    return chipText(node) ?? '';
  },
});

export const FileMentionNode = Node.create({
  name: FILE_MENTION,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: false,

  addAttributes() {
    return {
      path: { default: '' },
      dir: { default: false },
      raw: { default: '' },
    };
  },

  renderHTML({ node }) {
    return ['span', { 'data-file-mention': '' }, chipText(node) ?? ''];
  },

  renderText({ node }) {
    return chipText(node) ?? '';
  },
});

function partContent(part: UserMessagePart): JSONContent[] {
  switch (part.kind) {
    case 'text':
      return part.text ? [{ type: 'text', text: part.text }] : [];
    case 'reference':
      return [{ type: REFERENCE, attrs: { kind: part.ref.kind, id: part.ref.id, label: part.label, raw: part.raw } }];
    case 'file':
      return [{ type: FILE_MENTION, attrs: { path: part.path, dir: part.dir, raw: part.raw } }];
  }
}

export function docContent(value: string): JSONContent {
  return {
    type: 'doc',
    content: value.split('\n').map((line) => {
      const content = parseUserBody(line).flatMap(partContent);
      return content.length > 0 ? { type: 'paragraph', content } : { type: 'paragraph' };
    }),
  };
}

/** `text` as something to insert at the caret: its first and last lines join
 *  the line they land in. */
export function textSlice(schema: Schema, text: string): Slice {
  return new Slice(schema.nodeFromJSON(docContent(text)).content, 1, 1);
}

function inlineText(node: PMNode, masked: boolean): string {
  if (node.isText) return node.text ?? '';
  const text = chipText(node) ?? '';
  return masked ? CHIP_MASK.repeat(text.length) : text;
}

function lineText(block: PMNode, masked: boolean): string {
  let line = '';
  block.forEach((child) => {
    line += inlineText(child, masked);
  });
  return line;
}

/** The text of whole lines or of a run inside one (a copied slice). */
export function fragmentText(fragment: Fragment, masked = false): string {
  const lines: string[] = [];
  let inline = '';
  let blocks = false;
  fragment.forEach((node) => {
    if (node.isTextblock) {
      blocks = true;
      lines.push(lineText(node, masked));
    } else {
      inline += inlineText(node, masked);
    }
  });
  return blocks ? lines.join('\n') : inline;
}

export function docText(doc: PMNode): string {
  return fragmentText(doc.content);
}

/** The value with every chip's characters replaced by {@link CHIP_MASK}, for
 *  trigger detection: a chip's own `@` or `#` is not one being typed. */
export function maskedDocText(doc: PMNode): string {
  return fragmentText(doc.content, true);
}

function inlineLength(node: PMNode): number {
  return inlineText(node, false).length;
}

/** Offset into {@link docText} of document position `pos`. */
export function offsetAt(doc: PMNode, pos: number): number {
  let offset = 0;
  let result: number | null = null;
  doc.forEach((block, blockPos, index) => {
    if (result !== null) return;
    if (index > 0) offset += 1;
    const start = blockPos + 1;
    if (pos > start + block.content.size && index < doc.childCount - 1) {
      offset += lineText(block, false).length;
      return;
    }
    let at = offset;
    let done = false;
    block.forEach((child, childOffset) => {
      if (done) return;
      const from = start + childOffset;
      if (pos <= from) {
        done = true;
        return;
      }
      if (child.isText && pos < from + child.nodeSize) {
        at += pos - from;
        done = true;
        return;
      }
      at += inlineLength(child);
    });
    result = at;
  });
  return result ?? offset;
}

/** Document position of offset `offset` into {@link docText}. */
export function posAt(doc: PMNode, offset: number): number {
  let lineStart = 0;
  let result: number | null = null;
  doc.forEach((block, blockPos, index) => {
    if (result !== null) return;
    if (index > 0) lineStart += 1;
    const start = blockPos + 1;
    const length = lineText(block, false).length;
    if (offset > lineStart + length && index < doc.childCount - 1) {
      lineStart += length;
      return;
    }
    let at = lineStart;
    let pos = start;
    let found: number | null = null;
    block.forEach((child) => {
      if (found !== null) return;
      const childLength = inlineLength(child);
      if (offset <= at + childLength) {
        found = child.isText
          ? pos + Math.max(0, offset - at)
          : offset - at <= childLength / 2
            ? pos
            : pos + child.nodeSize;
        return;
      }
      at += childLength;
      pos += child.nodeSize;
    });
    result = found ?? start + block.content.size;
  });
  return result ?? Math.max(1, doc.content.size - 1);
}
