/**
 * Chat annotations: a passage selected in the transcript, with an optional
 * comment, carried in the composer until the next send.
 *
 * Like `#` references (lib/composer-references.ts) they are composer state the
 * textarea never sees, and they reach the agent as text: at send time the list
 * becomes a numbered block of quotes and comments under the typed message.
 * Nothing is stored server-side, so the agent, the transcript and the mobile
 * app all read the same plain text.
 *
 * A task comment can be annotated the same way: "Add to reply" on a selection
 * in a thread puts the passage in that thread's reply box, which keeps its
 * list in memory like its draft (app/dashboard/tasks/[taskId]/comment-composer.tsx)
 * and sends it in the `markdown` format, since a comment is rendered.
 *
 * Two surfaces hold them in the chat. The composer keeps a list per session in
 * sessionStorage, so switching sessions and coming back keeps them, like the
 * draft. "Ask in new chat" hands one quote to a new-session composer, where it
 * is part of the draft until the session spawns, the chip is removed or a
 * `?prompt=` link replaces the draft.
 *
 * Lives outside the components so it can be unit-tested — the vitest setup
 * runs in the `node` environment and cannot render components.
 */

/** What was quoted, when it isn't text the user selected. */
export type AnnotationSubject = 'element' | 'errors';

export interface ChatAnnotation {
  id: string;
  /** The selected text, normalised by `normalizeSelectedText`. */
  quote: string;
  /** The user's note on it; empty when they added none. */
  comment: string;
  subject?: AnnotationSubject;
}

/** Longest quote kept; a longer selection is cut with a marker. */
export const MAX_QUOTE_CHARS = 4000;

/**
 * A DOM selection as a quote: CRLF folded, trailing spaces stripped per line,
 * runs of blank lines (block boundaries in `Selection.toString()`) squeezed to
 * one, the whole trimmed, then clamped.
 */
export function normalizeSelectedText(text: string): string {
  const cleaned = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t ]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (cleaned.length <= MAX_QUOTE_CHARS) return cleaned;
  return `${cleaned.slice(0, MAX_QUOTE_CHARS).trimEnd()}\n… (truncated)`;
}

export function createAnnotation(quote: string, comment = '', subject?: AnnotationSubject): ChatAnnotation {
  const id =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  return { id, quote: normalizeSelectedText(quote), comment: comment.trim(), ...(subject ? { subject } : {}) };
}

/**
 * How the sent text is displayed. `plain`: the chat's user bubble, which shows
 * the text as typed. `markdown`: a task comment, which is rendered, and where a
 * comment line straight under its quote would be read as part of the quote
 * (a lazy continuation line), so a blank line separates the two.
 */
export type AnnotationFormat = 'plain' | 'markdown';

/**
 * One list item: the quote as `>` lines, then the comment. The continuation
 * lines are indented under the number so the block reads as a list both raw
 * and to an agent parsing markdown.
 */
function formatAnnotation(annotation: ChatAnnotation, index: number, format: AnnotationFormat): string {
  const marker = `${index + 1}. `;
  const indent = ' '.repeat(marker.length);
  const quoteLines = annotation.quote
    .split('\n')
    .map((line, i) => `${i === 0 ? marker : indent}>${line ? ` ${line}` : ''}`);
  const comment = annotation.comment.trim();
  if (!comment) return quoteLines.join('\n');
  const commentLines = comment
    .split('\n')
    .map((line, i) => `${indent}${i === 0 ? 'Comment: ' : ''}${line}`);
  const gap = format === 'markdown' ? [''] : [];
  return [...quoteLines, ...gap, ...commentLines].join('\n');
}

/**
 * The numbered quotes, with no header line: the block is read by the agent,
 * and the `>` quotes already say what they are.
 */
export function buildAnnotationBlock(annotations: ChatAnnotation[], format: AnnotationFormat = 'plain'): string {
  return annotations
    .filter((a) => a.quote.trim())
    .map((a, i) => formatAnnotation(a, i, format))
    .join('\n\n');
}

/** Typed text first, then the annotations under a rule, as `#` references do. */
export function appendAnnotations(
  body: string,
  annotations: ChatAnnotation[],
  format: AnnotationFormat = 'plain',
): string {
  const block = buildAnnotationBlock(annotations, format);
  if (!block) return body;
  return body ? `${body}\n\n---\n${block}` : block;
}

/** A stored list, keeping only well-formed entries. */
export function parseAnnotations(raw: unknown): ChatAnnotation[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatAnnotation[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const { id, quote, comment, subject } = item as Record<string, unknown>;
    if (typeof id !== 'string' || typeof quote !== 'string' || !quote.trim()) continue;
    out.push({
      id,
      quote,
      comment: typeof comment === 'string' ? comment : '',
      ...(subject === 'element' || subject === 'errors' ? { subject } : {}),
    });
  }
  return out;
}

type StorageArea = 'sessionStorage' | 'localStorage';

function readJson(key: string, area: StorageArea = 'sessionStorage'): unknown {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window[area].getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown | null, area: StorageArea = 'sessionStorage'): void {
  if (typeof window === 'undefined') return;
  try {
    if (value === null) window[area].removeItem(key);
    else window[area].setItem(key, JSON.stringify(value));
  } catch {
    /* ignore quota errors — the annotations just don't survive a reload */
  }
}

const sessionKey = (instanceId: string) => `vicoa:chat-annotations:${instanceId}`;

export function loadSessionAnnotations(instanceId: string): ChatAnnotation[] {
  return parseAnnotations(readJson(sessionKey(instanceId)));
}

export function saveSessionAnnotations(instanceId: string, annotations: ChatAnnotation[]): void {
  writeJson(sessionKey(instanceId), annotations.length > 0 ? annotations : null);
}

const HANDOFF_KEY = 'vicoa:annotation-handoff';

/** With `draftKey` (`newChatDraftKey`), a new chat tab's quotes: they outlive
 *  the window, as its prompt draft does. Without it, the page's, which don't. */
function handoffSlot(draftKey: string | undefined): [key: string, area: StorageArea] {
  return draftKey ? [`${HANDOFF_KEY}:${draftKey}`, 'localStorage'] : [HANDOFF_KEY, 'sessionStorage'];
}

export function saveAnnotationHandoff(annotations: ChatAnnotation[], draftKey?: string): void {
  const [key, area] = handoffSlot(draftKey);
  writeJson(key, annotations.length > 0 ? annotations : null, area);
}

export function loadAnnotationHandoff(draftKey?: string): ChatAnnotation[] {
  const [key, area] = handoffSlot(draftKey);
  return parseAnnotations(readJson(key, area));
}

export function clearAnnotationHandoff(draftKey?: string): void {
  saveAnnotationHandoff([], draftKey);
}
