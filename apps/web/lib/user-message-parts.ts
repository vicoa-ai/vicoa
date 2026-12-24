/**
 * A sent user message, split into what the person typed and what the composer
 * added for the agent under a `---` rule: the passages picked with "Add to
 * chat", then the details of each `#` reference. Nothing is stored beside the
 * message, so mobile, the agent and an older web build all read the same text.
 */

import type { ReferenceKind } from '@/lib/backend-api';
import { REFERENCE_BLOCK_HEADER } from '@/lib/composer-references';
import { inlineCodePath, quotedPath } from '@/lib/message-paths';
import { parseReferenceHref } from '@/lib/reference-links';

export type UserMessagePart =
  | { kind: 'text'; text: string }
  /** `label` is the text it was sent with (`#VIC-42`). */
  | { kind: 'reference'; ref: { kind: ReferenceKind; id: string }; label: string; raw: string }
  | { kind: 'file'; path: string; dir: boolean; raw: string };

export interface PickedPassage {
  quote: string;
  comment: string;
}

export interface ParsedUserMessage {
  body: UserMessagePart[];
  /** "Add to chat" passages sent under the message. */
  passages: PickedPassage[];
}

const RULE = '\n\n---\n';
const PASSAGE_START = /^1\. >/;
/** A numbered quote line, a line indented under it, or a blank. The indent is
 *  three spaces as sent, but the transcript collapses runs of spaces
 *  (lib/session-control-messages), so any will do. */
const PASSAGE_LINE = /^(?:\d+\. >.*| +\S.*|)$/;

function isPassageBlock(text: string): boolean {
  return PASSAGE_START.test(text) && text.split('\n').every((line) => PASSAGE_LINE.test(line));
}

/** Peel the composer's blocks off the end of `text`. */
function splitBlocks(text: string): { body: string; passages: string | null; references: string | null } {
  let body = text;
  let references: string | null = null;
  // A message with nothing typed is just a block, with no rule above it.
  if (body.startsWith(`${REFERENCE_BLOCK_HEADER}\n`)) {
    references = body;
    body = '';
  } else {
    const refAt = body.lastIndexOf(`${RULE}${REFERENCE_BLOCK_HEADER}\n`);
    if (refAt !== -1) {
      references = body.slice(refAt + RULE.length);
      body = body.slice(0, refAt);
    }
  }
  const at = body.lastIndexOf(RULE);
  if (at !== -1 && isPassageBlock(body.slice(at + RULE.length))) {
    return { body: body.slice(0, at), passages: body.slice(at + RULE.length), references };
  }
  if (isPassageBlock(body)) return { body: '', passages: body, references };
  return { body, passages: null, references };
}

export function parsePassages(block: string): PickedPassage[] {
  const out: PickedPassage[] = [];
  let current: { quote: string[]; comment: string[]; inComment: boolean } | null = null;
  const flush = () => {
    if (current) out.push({ quote: current.quote.join('\n'), comment: current.comment.join('\n').trim() });
  };
  for (const line of block.split('\n')) {
    const start = /^\d+\. >(?: (.*))?$/.exec(line);
    if (start) {
      flush();
      current = { quote: [start[1] ?? ''], comment: [], inComment: false };
      continue;
    }
    if (!current) continue;
    const body = line.replace(/^ +/, '');
    if (!current.inComment && /^>(?: |$)/.test(body)) {
      current.quote.push(body.replace(/^> ?/, ''));
    } else if (body.startsWith('Comment: ')) {
      current.inComment = true;
      current.comment.push(body.slice('Comment: '.length));
    } else if (current.inComment) {
      current.comment.push(body);
    }
  }
  flush();
  return out;
}

const MAX_TOKEN_CHARS = 32;

/** The backend's `slugify_token`: how a message sent before references were
 *  links named a session or automation (`#fix-the-diff-editor`). */
function slugify(label: string): string {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug.slice(0, MAX_TOKEN_CHARS).replace(/-+$/, '');
}

function referenceEntries(block: string | null): string[] {
  if (!block) return [];
  return block
    .slice(REFERENCE_BLOCK_HEADER.length)
    .split(/\n\n(?=(?:Task|Session|Automation) )/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

const UUID = /\bid: ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i;

/**
 * `#token` → the item it named, read from the details block of a message sent
 * before references were written as links: each entry opens with what it is
 * (`Task VIC-42: …`, `Session "…"`) and lists its `id:`.
 */
function tokensFromContext(block: string | null): Map<string, { kind: ReferenceKind; id: string }> {
  const tokens = new Map<string, { kind: ReferenceKind; id: string }>();
  for (const text of referenceEntries(block)) {
    const id = UUID.exec(text)?.[1]?.toLowerCase();
    if (!id) continue;
    const keyed = /^Task ([A-Z][A-Z0-9]*-\d+): /.exec(text);
    if (keyed) {
      tokens.set(keyed[1], { kind: 'task', id });
      continue;
    }
    const named = /^(Task|Session|Automation) "(.*)"/.exec(text);
    if (!named) continue;
    const kind: ReferenceKind = named[1] === 'Task' ? 'task' : named[1] === 'Session' ? 'session' : 'automation';
    const slug = slugify(named[2]);
    if (slug) tokens.set(slug, { kind, id });
  }
  return tokens;
}

// `[label](/dashboard/…)`, a `#token`, or an `@path` / `@"path with spaces"`;
// the last two only at the start of the text or after whitespace.
const INLINE = /\[((?:\\.|[^\]\\\n])*)\]\((\/dashboard\/[^)\s]+)\)|(?<=^|\s)#([A-Za-z0-9][\w-]*)|(?<=^|\s)@(?:"((?:\\.|[^"\\\n])+)"|([^\s"]+))/g;

function unescapeLabel(label: string): string {
  return label.replace(/\\(.)/g, '$1');
}

export function parseUserBody(body: string, context: string | null = null): UserMessagePart[] {
  const parts: UserMessagePart[] = [];
  const legacy = tokensFromContext(context);
  let cursor = 0;
  const pushText = (text: string) => {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (last?.kind === 'text') last.text += text;
    else parts.push({ kind: 'text', text });
  };
  for (const match of body.matchAll(INLINE)) {
    const start = match.index ?? 0;
    const raw = match[0];
    let part: UserMessagePart | null = null;
    if (match[2] !== undefined) {
      const ref = parseReferenceHref(match[2]);
      if (ref) part = { kind: 'reference', ref, label: unescapeLabel(match[1] ?? ''), raw };
    } else if (match[3] !== undefined) {
      const token = match[3];
      const ref = legacy.get(token) ?? legacy.get(token.toLowerCase());
      if (ref) part = { kind: 'reference', ref, label: `#${token}`, raw };
    } else {
      const quoted = match[4] !== undefined;
      const written = quoted ? (match[4] ?? '').replace(/\\(.)/g, '$1') : (match[5] ?? '');
      // An unquoted mention ends before a sentence's punctuation.
      const path = quoted ? written : written.replace(/[.,;:!?)]+$/, '');
      // Quotes are a deliberate mention, so any name counts (`@"notes"`).
      const candidate = !path ? null : quoted ? (quotedPath(path) ?? { path, dir: /[\\/]$/.test(path) }) : inlineCodePath(path);
      if (candidate) {
        const used = quoted ? raw : `@${path}`;
        pushText(body.slice(cursor, start));
        parts.push({ kind: 'file', path: candidate.path.replace(/[\\/]+$/, ''), dir: candidate.dir, raw: used });
        cursor = start + used.length;
        continue;
      }
    }
    if (!part) continue;
    pushText(body.slice(cursor, start));
    parts.push(part);
    cursor = start + raw.length;
  }
  pushText(body.slice(cursor));
  return parts;
}

/** What an `@` pick writes for `path` (a folder ends in `/`): bare, or quoted
 *  when the bare form would not read back as that path. */
export function fileMentionText(path: string): string {
  const bare = `@${path}`;
  const parts = parseUserBody(bare);
  if (parts.length === 1 && parts[0]?.kind === 'file' && parts[0].raw === bare) return bare;
  return `@"${path.replace(/["\\]/g, '\\$&')}"`;
}

/** The bubble leaves out the reference details: they are for the agent. */
export function parseUserMessage(text: string): ParsedUserMessage {
  const { body, passages, references } = splitBlocks(text);
  if (references && !body && !passages) return { body: [{ kind: 'text', text: references }], passages: [] };
  return {
    body: parseUserBody(body, references),
    passages: passages ? parsePassages(passages) : [],
  };
}

export function withoutReferenceDetails(text: string): string {
  const { body, passages, references } = splitBlocks(text);
  if (!references || (!body && !passages)) return text;
  return text.slice(0, -(RULE.length + references.length));
}

/** Adds each reference's heading: its chip shows the title, but the link only
 *  holds `#VIC-42`. */
export function userMessageSearchText(text: string): string {
  const shown = withoutReferenceDetails(text);
  if (shown === text) return text;
  const headings = referenceEntries(splitBlocks(text).references).map((entry) => entry.split('\n', 1)[0]);
  return [shown, ...headings].join('\n');
}

/** What the person typed, for putting a queued message back in the composer. */
export function userMessageBody(text: string): string {
  return splitBlocks(text).body;
}

/** The typed text with each reference as its `#token` and each file as written,
 *  for the queue's preview. */
export function userMessagePreview(text: string): string {
  const { body, references } = splitBlocks(text);
  return parseUserBody(body, references)
    .map((part) => (part.kind === 'text' ? part.text : part.kind === 'reference' ? part.label : part.raw))
    .join('');
}
