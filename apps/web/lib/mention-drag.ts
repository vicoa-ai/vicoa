/**
 * A reference or a file dragged out of a chat onto a composer. The drag
 * carries what the composer would write for it (`[label](/dashboard/…)`, or
 * `@path`) under a type of its own, and the same text as plain text for a
 * drop anywhere else.
 */

export const MENTION_MIME = 'application/x-vicoa-mention';

export function startMentionDrag(dataTransfer: DataTransfer, text: string): void {
  dataTransfer.setData(MENTION_MIME, text);
  dataTransfer.setData('text/plain', text);
  dataTransfer.effectAllowed = 'copy';
}

/** During dragover, when the text itself can't be read yet. */
export function isMentionDrag(dataTransfer: DataTransfer | null): boolean {
  return !!dataTransfer && Array.from(dataTransfer.types).includes(MENTION_MIME);
}

export function droppedMention(dataTransfer: DataTransfer | null): string | null {
  return dataTransfer?.getData(MENTION_MIME) || null;
}

export function spacedMention(text: string, before: string, after: string): string {
  return `${before && !/\s$/.test(before) ? ' ' : ''}${text}${/^\s/.test(after) ? '' : ' '}`;
}
