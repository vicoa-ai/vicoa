/**
 * The composers on screen, so something outside a chat (the file tree's menu,
 * a selection in an open file) can put a mention or a quote in one without
 * knowing which chat is open.
 */

import type { AnnotationSubject } from '@/lib/chat-annotations';

export interface ComposerTarget {
  /** The one in use, when several are on screen. */
  inUse: boolean;
  addMention: (text: string) => void;
  addFiles: (files: File[]) => void;
  /** Returns the annotation's id, or null if it couldn't be added. */
  addAnnotation: (quote: string, subject?: AnnotationSubject) => string | null;
  /** With `send`, the message goes out too (only where `sendsComments`). */
  commentAnnotation: (id: string, comment: string, send: boolean) => void;
  sendsComments: boolean;
}

const targets = new Set<ComposerTarget>();
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of listeners) listener();
}

export function registerComposer(target: ComposerTarget): () => void {
  targets.add(target);
  changed();
  return () => {
    targets.delete(target);
    changed();
  };
}

export function onComposersChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The composer in use, else the last one registered. */
export function currentComposer(): ComposerTarget | null {
  const all = [...targets];
  return all.findLast((t) => t.inUse) ?? all.at(-1) ?? null;
}

/** Put `text` after the current composer's draft. False when there is none. */
export function mentionInComposer(text: string): boolean {
  const target = currentComposer();
  target?.addMention(text);
  return target !== null;
}
