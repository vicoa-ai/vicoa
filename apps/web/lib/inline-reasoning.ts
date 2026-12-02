/**
 * Reasoning a model wrote *inline* in a reply, between delimiters its model
 * server did not parse out:
 *
 *   <think>…</think>          the common form; also <thinking>
 *   <mm:think>…</mm:think>    a namespaced form — MiniMax-M3; <seed:think> Seed-OSS
 *   [THINK]…[/THINK]          Magistral
 *   ◁think▷…◁/think▷          Kimi-VL-Thinking
 *
 * The daemon now splits these off into a metadata-tagged thinking row
 * (`backend/src/integrations/headless/inline_reasoning.py`), but rows stored
 * before that — or posted by an older daemon — still carry them in their
 * content, where CommonMark draws `<mm:think>` as an autolink and
 * `</mm:think>` as literal text. This splits such a row so it can render as a
 * Thinking card plus the answer.
 *
 * Same delimiter table and rules as the daemon, applied to one message at a
 * time; `backend/src/integrations/headless/tests/inline_reasoning_cases.json`
 * holds the cases both must agree on.
 * - an opener counts only at the start of a line, outside a ``` fence;
 * - inside reasoning, the first closer of the same family ends it;
 * - a closer with no opener before it (the opener was prefilled, or sits in
 *   the previous message because the stream was flushed mid-thought) makes the
 *   text before it reasoning — once per message, never for inline code;
 * - an unclosed block runs to the end of the message.
 */

const XML_NAME = '(?:[A-Za-z][\\w-]*:)?think(?:ing)?';

/** Opener / closer patterns per family — mirror `DELIMITERS` in the daemon. */
const DELIMITERS: readonly { opener: string; closer: string }[] = [
  // <think>, <thinking>, and namespaced forms (<mm:think>, <seed:think>).
  { opener: `<${XML_NAME}>`, closer: `</${XML_NAME}>` },
  { opener: '\\[THINK\\]', closer: '\\[/THINK\\]' },
  { opener: '◁think▷', closer: '◁/think▷' },
];

// One alternation over every family; group `o<i>` / `c<i>` names which family
// matched and whether it opens or closes.
const TOKEN_RE = new RegExp(
  DELIMITERS.map((d, i) => `(?<o${i}>${d.opener})|(?<c${i}>${d.closer})`).join('|'),
  'gi',
);

export interface InlineReasoningSplit {
  /** The reasoning, trimmed; '' when the delimiters wrapped nothing. */
  reasoning: string;
  /** The reply with the reasoning and its delimiters removed, trimmed. */
  answer: string;
}

function atLineStart(text: string): boolean {
  return text.slice(text.lastIndexOf('\n') + 1).trim() === '';
}

function insideFence(text: string): boolean {
  return (text.split('```').length - 1) % 2 === 1;
}

function matchedToken(groups: Record<string, string | undefined>): { closing: boolean; family: number } {
  const name = Object.keys(groups).find((key) => groups[key] !== undefined) ?? 'o0';
  return { closing: name.startsWith('c'), family: Number(name.slice(1)) };
}

/** Split inline reasoning out of a reply, or null when it has none. */
export function splitInlineReasoning(content: string): InlineReasoningSplit | null {
  if (!/think/i.test(content)) return null;

  const reasoning: string[] = [];
  let answer = '';
  let pos = 0;
  let openFamily: number | null = null;
  let sawReasoning = false;

  for (const match of content.matchAll(TOKEN_RE)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const before = content.slice(pos, start);
    const { closing, family } = matchedToken(match.groups ?? {});

    if (openFamily !== null) {
      // Anything but this family's closer stays as text (pos not advanced).
      if (closing && family === openFamily) {
        reasoning.push(before);
        openFamily = null;
        pos = end;
      }
      continue;
    }

    const prefix = answer + before;
    if (insideFence(prefix)) continue;
    if (!closing && atLineStart(prefix)) {
      answer = prefix;
      openFamily = family;
      sawReasoning = true;
      pos = end;
    } else if (closing && !sawReasoning && !prefix.endsWith('`')) {
      reasoning.push(prefix);
      answer = '';
      sawReasoning = true;
      pos = end;
    }
    // Anything else is a delimiter quoted in prose: left as text.
  }

  if (!sawReasoning) return null;
  const tail = content.slice(pos);
  if (openFamily !== null) reasoning.push(tail);
  else answer += tail;

  return {
    reasoning: reasoning
      .map((part) => part.trim())
      .filter(Boolean)
      .join('\n\n'),
    answer: answer.trim(),
  };
}
