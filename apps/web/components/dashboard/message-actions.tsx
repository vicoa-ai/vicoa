'use client';

import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Loader2, Split } from 'lucide-react';
import { formatDateGroup, parseUTCTimestamp } from '@/lib/message-grouping';
import { IconSwap } from '@/components/ui/icon-swap';

/**
 * Local time for the message footer — bare "10:30 AM" today, and widening to
 * "Yesterday …" / "Jan 15, …" / "Jan 15, 2024, …" as the message ages. Shares
 * the date separators' formatter so both read alike.
 */
export function formatMessageTime(timestamp: string): string {
  if (!timestamp) return '';
  const date = parseUTCTimestamp(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  return formatDateGroup(date);
}

const ACTION_BUTTON_CLASS =
  'cursor-pointer rounded p-1 text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

/**
 * Hover-revealed footer under a chat bubble: copy, fork and the message's time.
 * Every user message gets one; on the agent side only the message that ends a
 * turn does (see lib/agent-turns.ts), so a run of agent messages doesn't stack
 * up a reserved row each.
 *
 * The row is always in the layout and only fades in, so hovering never changes
 * a row's height — Virtuoso would otherwise re-measure and shift the transcript
 * under the cursor. It is `select-none`: a drag that overshoots the bubble's
 * last line by a few pixels lands here (the row is hit-testable while the
 * message is hovered), and without it the timestamp rode along into the
 * selection and the clipboard.
 */
export const MessageActions = memo(function MessageActions({
  timestamp,
  text,
  onFork,
  forkBusy = false,
  align,
}: {
  timestamp: string;
  /**
   * Text put on the clipboard — the message as rendered, not the raw payload.
   * On an agent footer that is the whole turn, not just the final message.
   */
  text: string;
  /** Omitted for user messages: a fork always resumes from an agent turn. */
  onFork?: () => void;
  /** The fork is loading the full history: spinner in place of the icon. */
  forkBusy?: boolean;
  align: 'left' | 'right';
}) {
  const [copied, setCopied] = useState(false);
  const resetRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (resetRef.current) clearTimeout(resetRef.current);
  }, []);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (resetRef.current) clearTimeout(resetRef.current);
      resetRef.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard can be blocked (insecure context / denied permission); the
      // message stays selectable on screen.
    }
  }, [text]);

  // An image-only message has no text to copy — it still gets a time.
  const copyButton = text.trim() ? (
    <button
      type="button"
      onClick={handleCopy}
      title={copied ? 'Copied' : 'Copy message'}
      aria-label={copied ? 'Copied' : 'Copy message'}
      className={ACTION_BUTTON_CLASS}
    >
      <IconSwap active={copied} from={<Copy className="h-3.5 w-3.5" />} to={<Check className="h-3.5 w-3.5" />} />
    </button>
  ) : null;

  const forkButton = onFork ? (
    <button
      type="button"
      onClick={onFork}
      disabled={forkBusy}
      title={forkBusy ? 'Loading the full history…' : 'Fork into a new session from here'}
      aria-label={forkBusy ? 'Loading the full history' : 'Fork into a new session from here'}
      aria-busy={forkBusy}
      className={`${ACTION_BUTTON_CLASS} disabled:cursor-default`}
    >
      {forkBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Split className="h-3.5 w-3.5" />}
    </button>
  ) : null;

  const time = (
    <span className="px-1 font-mono text-[11px] text-muted-foreground/60">
      {formatMessageTime(timestamp)}
    </span>
  );

  return (
    <div
      className={`-mt-1 flex items-center gap-0.5 select-none transition-opacity duration-150 group-hover/message:pointer-events-auto group-hover/message:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 ${
        // Stays visible while the fork loads, so the spinner survives the
        // pointer leaving the row.
        forkBusy ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
      } ${align === 'right' ? 'justify-end pr-3' : 'justify-start pl-3'}`}
    >
      {/* Mirrored around the bubble's edge: the icons sit outermost either way,
          so a user row reads "time, copy" and an agent row "copy, fork, time". */}
      {align === 'right' ? (
        <>
          {time}
          {copyButton}
          {forkButton}
        </>
      ) : (
        <>
          {copyButton}
          {forkButton}
          {time}
        </>
      )}
    </div>
  );
});
