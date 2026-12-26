'use client';

import { useState } from 'react';
import { Brain, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { isTextSelectionClick } from '@/lib/text-selection';
import { MessageMarkdown } from '@/components/ui/message-markdown';
import { useChanged } from '@/lib/hooks/use-changed';
import { HighlightedText, useFindHighlight } from '@/components/dashboard/chat-find-context';
import type { MessageResponse } from '@/lib/backend-api';
import { splitInlineReasoning } from '@/lib/inline-reasoning';

/**
 * A collapsed "Thinking" card for a model-reasoning message.
 *
 * The backend tags a reasoning row with
 * `message_metadata.thinking = { source }` (see
 * `integrations/headless/thinking.py`) — Claude `ThinkingBlock`s and Codex
 * `reasoning` items both land here. The reasoning text rides in the row
 * `content`; this card wraps it in a collapse (mirroring `SubagentGroup`'s
 * chrome) so reasoning is available but never floods the transcript.
 */

// Kept structural (not imported from chat-message-item) to avoid a circular
// import — chat-message-item imports this module.
type UiAgentType = 'claude' | 'codex' | 'opencode';

export interface ThinkingPayload {
  source: string;
}

/** Read a message's `message_metadata.thinking` payload, or null when absent /
    malformed. Mirrors `parseSubagentPayload` (subagent-grouping.ts).

    An untagged agent row that is nothing but inline reasoning
    (`<mm:think>…`, see `lib/inline-reasoning.ts`) counts as one too, with
    source `'inline'` — rows an older daemon stored before it split them. */
export function parseThinkingPayload(message: MessageResponse): ThinkingPayload | null {
  const metadata = message.message_metadata as Record<string, unknown> | null | undefined;
  const raw = metadata?.thinking as Record<string, unknown> | undefined;
  if (!raw || typeof raw !== 'object') {
    return isInlineReasoningOnly(message) ? { source: 'inline' } : null;
  }
  const source = typeof raw.source === 'string' ? raw.source : '';
  return { source };
}

function isInlineReasoningOnly(message: MessageResponse): boolean {
  const sender = message.sender_type.toLowerCase();
  if (sender === 'user' || sender === 'human') return false;
  const split = splitInlineReasoning(message.content);
  return split !== null && split.reasoning !== '' && split.answer === '';
}

// Codex prefixes reasoning with a "Reasoning:" label (kept in `content` so
// pre-card clients still show it inline). Inside the card the header already
// says "Thinking", so strip the redundant prefix for display. The optional
// "🧠 " covers older daemons that still emit the emoji label. Inline
// reasoning tags (`<mm:think>`) are dropped the same way.
function displayBody(content: string): string {
  const text = splitInlineReasoning(content)?.reasoning || content;
  return text.replace(/^\s*(?:🧠\s*)?Reasoning:\s*\n?/, '').trim() || text;
}

/** Controlled collapse — expansion state owned by the caller. */
export function ThinkingCard({
  content,
  agentType,
  expanded,
  onToggle,
}: {
  content: string;
  agentType: UiAgentType;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { query: findQuery } = useFindHighlight();
  const toggled = useChanged(expanded);
  const body = displayBody(content);
  const preview = body.split('\n').find((line) => line.trim())?.trim() ?? '';
  // Undefined unless the body really matches, so a non-matching card keeps
  // MessageMarkdown's memo instead of re-parsing on every keystroke.
  const highlightQuery =
    findQuery !== '' && body.toLowerCase().includes(findQuery.toLowerCase()) ? findQuery : undefined;

  return (
    <div>
      <button
        type="button"
        onClick={(e) => {
          if (!isTextSelectionClick(e)) onToggle();
        }}
        aria-expanded={expanded}
        className="flex w-full min-w-0 items-center gap-1.5 rounded -mx-0.5 px-0.5 py-0.5 text-left cursor-pointer hover:bg-muted/40 select-text"
      >
        <Brain className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70" aria-hidden="true" />
        <span className="min-w-0 shrink-0 text-muted-foreground">Thinking</span>
        {!expanded && preview && (
          <span className="min-w-0 truncate italic text-muted-foreground/70" title={preview}>
            <HighlightedText text={preview} query={findQuery} />
          </span>
        )}
        <ChevronRight
          className={cn(
            'h-3.5 w-3.5 shrink-0 text-muted-foreground/60 transition-transform',
            expanded && 'rotate-90',
          )}
        />
      </button>
      {expanded && (
        <div className={cn('ml-1.5 mt-1.5 border-l border-border/40 pl-2.5 italic text-muted-foreground', toggled && 'motion-fade-in')}>
          <div className="markdown-content">
            <MessageMarkdown agentType={agentType} highlightQuery={highlightQuery}>
              {body}
            </MessageMarkdown>
          </div>
        </div>
      )}
    </div>
  );
}

/** Self-contained variant with local expansion state — for use in `MessageItem`,
    which owns no page-level expansion set. Collapsed by default; a Virtuoso
    recycle re-collapses (acceptable for secondary reasoning content, matching
    `StandaloneToolUse`). */
export function StandaloneThinkingCard({
  content,
  agentType,
}: {
  content: string;
  agentType: UiAgentType;
}) {
  const [expanded, setExpanded] = useState(false);
  // Find searches the reasoning body (it is the row's `content`), so a match
  // has to open the card — otherwise the hit is counted but never shown.
  const { query: findQuery } = useFindHighlight();
  const findHit = findQuery !== '' && displayBody(content).toLowerCase().includes(findQuery.toLowerCase());
  return (
    <ThinkingCard
      content={content}
      agentType={agentType}
      expanded={expanded || findHit}
      onToggle={() => setExpanded((current) => !current)}
    />
  );
}
