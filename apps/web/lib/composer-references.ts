/** `#` references — pointing the current session at another Vicoa thing.
 *
 * `@` mentions a file; `#` mentions a *session*, *task* or *automation*. A
 * pick writes a link into the draft, `[#VIC-42](/dashboard/tasks/<id>)`
 * (lib/reference-links), which the composer draws as a chip. The link is the
 * reference: it carries the id, so a draft restored from storage, a pasted
 * link and a picked row all count the same, and deleting the chip drops it.
 *
 * Lives outside `components/chat-input.tsx` so it can be unit-tested — the
 * vitest setup runs in the `node` environment and cannot render components.
 */

import type {
  ReferenceCandidate,
  ReferenceDetail,
  ReferenceKind,
} from '@/lib/backend-api';
import { referenceLinksIn } from '@/lib/reference-links';

/** A picked reference, carried alongside the draft until it is sent. */
export interface ComposerReference {
  kind: ReferenceKind;
  id: string;
  /** Text after "#", e.g. `VIC-42`. Whitespace-free by construction. */
  token: string;
  label: string;
  /** The rendered block; empty when the expansion fetch failed. */
  context: string;
}

export function toComposerReference(detail: ReferenceDetail): ComposerReference {
  return {
    kind: detail.kind,
    id: detail.id,
    token: detail.token,
    label: detail.label,
    context: detail.context,
  };
}

const KIND_NOUN: Record<ReferenceKind, string> = {
  session: 'Session',
  task: 'Task',
  automation: 'Automation',
};

/**
 * The one line a reference is worth before its expansion arrives.
 *
 * A pick inserts its token instantly and fetches the full block behind it, so
 * a send in that window — or after a failed fetch — would otherwise ship a
 * `#token` the agent has no way to resolve. This keeps the message honest
 * with what the picker already knew.
 */
export function fallbackReferenceContext(item: ReferenceCandidate): string {
  const noun = KIND_NOUN[item.kind];
  const facts = [item.meta, `id: ${item.id}`].filter(Boolean).join(' · ');
  return `${noun} "${item.label}"\n${facts}`;
}

export function candidateToComposerReference(
  item: ReferenceCandidate,
): ComposerReference {
  return {
    kind: item.kind,
    id: item.id,
    token: item.token,
    label: item.label,
    context: fallbackReferenceContext(item),
  };
}

/** The trigger token the caret currently sits in, or null. */
export interface TriggerToken {
  /** Index of the trigger character itself. */
  start: number;
  /** Index just past the token (exclusive) — the first whitespace, or EOL. */
  end: number;
  /** Everything between the trigger and `end`. */
  query: string;
}

/**
 * Find the `trigger`-led token the caret is inside.
 *
 * The rules match the `@` detection in `mention-textarea.tsx`, so `@` and `#`
 * can never both claim the caret: the trigger must start the text or follow
 * whitespace, and the caret must sit within the token it opens.
 */
export function detectTriggerToken(
  text: string,
  cursor: number,
  trigger: string,
): TriggerToken | null {
  const start = text.lastIndexOf(trigger, Math.max(0, cursor - 1));
  if (start === -1) return null;

  const after = text.slice(start + 1);
  const whitespaceIndex = after.search(/\s/);
  const end = whitespaceIndex === -1 ? text.length : start + 1 + whitespaceIndex;
  if (cursor < start || cursor > end) return null;
  if (start !== 0 && !/\s/.test(text[start - 1])) return null;

  return { start, end, query: text.slice(start + 1, end) };
}

/** Replace `token`'s slice with `#<value>`, leaving the caret after it. */
export function replaceTriggerToken(
  text: string,
  token: TriggerToken,
  trigger: string,
  value: string,
): { text: string; cursor: number } {
  return replaceTokenWith(text, token, `${trigger}${value}`);
}

/**
 * Replace `token`'s slice with `inserted` as written, plus a space unless one
 * follows, leaving the caret after it. For a pick that leaves more than the
 * bare token behind (a stored description writes a link, see
 * lib/reference-links).
 */
export function replaceTokenWith(
  text: string,
  token: TriggerToken,
  inserted: string,
): { text: string; cursor: number } {
  const before = text.slice(0, token.start);
  const after = text.slice(token.end);
  const needsSpace = after === '' || !after.startsWith(' ');
  const written = `${inserted}${needsSpace ? ' ' : ''}`;
  return {
    text: `${before}${written}${after}`,
    cursor: before.length + written.length,
  };
}

/** What stands in for a chip in the text trigger detection reads, so a
 *  chip's own `@` or `#` never opens a panel. One per character of the
 *  chip's text, so offsets match the real value. */
export const CHIP_MASK = '\uFFFC';

/** How far back from the caret a `#` still opens the panel. Titles run to a
 *  few words; past this the `#` is something else (an issue number, a
 *  heading) and the text after it is just the message. */
const MAX_REFERENCE_QUERY = 64;

/**
 * The `#` query the caret is typing, spaces included, so a title can be
 * searched by its words (`#fix diff editor`).
 *
 * Whether a query with a space is still a query is for the panel to judge:
 * the composer stops asking once one finds nothing (see MentionTextarea).
 */
export function detectReferenceQuery(text: string, cursor: number): TriggerToken | null {
  const floor = Math.max(0, cursor - MAX_REFERENCE_QUERY - 1);
  for (let i = cursor - 1; i >= floor; i--) {
    const ch = text[i];
    if (ch === '\n' || ch === CHIP_MASK) return null;
    if (ch !== '#') continue;
    if (i > 0 && !/\s/.test(text[i - 1])) return null;
    const query = text.slice(i + 1, cursor);
    if (/^\s/.test(query)) return null;
    return { start: i, end: cursor, query };
  }
  return null;
}

export function addReference(
  refs: ComposerReference[],
  next: ComposerReference,
): ComposerReference[] {
  return [...refs.filter((r) => !(r.kind === next.kind && r.id === next.id)), next];
}

/** Sent for a link nothing was fetched for: the fetch failed, or the send beat
 *  it. */
export function linkedReferenceContext(kind: ReferenceKind, id: string, label: string): string {
  return `${KIND_NOUN[kind]} ${label}\nid: ${id}`;
}

export function activeReferences(
  known: ComposerReference[],
  text: string,
): ComposerReference[] {
  const out: ComposerReference[] = [];
  for (const link of referenceLinksIn(text)) {
    if (out.some((r) => r.kind === link.kind && r.id === link.id)) continue;
    out.push(
      known.find((r) => r.kind === link.kind && r.id === link.id) ?? {
        kind: link.kind,
        id: link.id,
        token: link.label.replace(/^#/, ''),
        label: link.label,
        context: linkedReferenceContext(link.kind, link.id, link.label),
      },
    );
  }
  return out;
}

export const REFERENCE_BLOCK_HEADER = 'Referenced with # in Vicoa:';

/**
 * The context block appended to the outgoing message.
 *
 * Sent as text rather than resolved by the agent on demand: the agent may have
 * no Vicoa CLI on its PATH, and even when it does, a reference the user typed
 * is context they have already decided is relevant — making the agent spend a
 * tool call to discover it is a worse trade than the tokens. Each block still
 * ends with the command to go deeper.
 */
export function buildReferenceBlock(refs: ComposerReference[]): string {
  const blocks = refs.map((ref) => ref.context.trim()).filter(Boolean);
  if (blocks.length === 0) return '';
  return [REFERENCE_BLOCK_HEADER, '', blocks.join('\n\n')].join('\n');
}

/** Typed text + folder chips + reference blocks, in the order the agent reads. */
export function composeOutgoingMessage(
  body: string,
  refs: ComposerReference[],
): string {
  const block = buildReferenceBlock(refs);
  if (!block) return body;
  return body ? `${body}\n\n---\n${block}` : block;
}

/**
 * The tasks a send referenced, first-typed first, each once.
 *
 * A `#` to a task only notes the session in that task's activity
 * (`recordReferences`); it never files the session under the task or moves
 * its status. That is starting a session from the task (its chip, `?taskId=`),
 * not naming it in a message.
 */
export function referencedTaskIds(refs: ComposerReference[]): string[] {
  const ids: string[] = [];
  for (const ref of refs) {
    if (ref.kind === 'task' && !ids.includes(ref.id)) ids.push(ref.id);
  }
  return ids;
}
