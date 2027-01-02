'use client';

import { useEffect, useRef, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronUp, Loader2, Search, X } from 'lucide-react';
import { NO_DRAG } from '@/lib/app-region';
import { useLeaveAnimation } from '@/lib/hooks/use-leave-animation';

interface ChatFindBarProps {
  query: string;
  /** Changes on every ⌘F — each change refocuses and selects the input. */
  focusToken: number;
  onQueryChange: (query: string) => void;
  /** Null while the first search hasn't answered. */
  matchCount: number | null;
  /** 1-based position of the active match; 0 when there are none. */
  activeOrdinal: number;
  /**
   * Set while the search covered only the loaded part: `loaded-only` when it
   * found nothing there and earlier messages remain, `searching` while they load.
   */
  scope?: 'loaded-only' | 'searching';
  onSearchEarlier?: () => void;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
  /**
   * Px on the transcript's right that the bar keeps clear of (the docked
   * summary card), so it pins to the top right of the chat lane instead.
   */
  clearRight?: number;
  label?: string;
}

// The bar's own gap from the right edge it pins to (Tailwind's `right-4`).
const FIND_BAR_EDGE = 16;

/**
 * Floating find bar pinned to the top-right of the transcript. It's a
 * zero-layout overlay (like the scroll-to-bottom button) so it never disturbs
 * Virtuoso's measurement / stick-to-bottom machinery.
 */
export function ChatFindBar({
  query,
  focusToken,
  onQueryChange,
  matchCount,
  activeOrdinal,
  scope,
  onSearchEarlier,
  onNext,
  onPrev,
  onClose,
  clearRight = 0,
  label = 'Find in conversation',
}: ChatFindBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  useLeaveAnimation(barRef, 'parent');

  useEffect(() => {
    // Autofocus + select on open, and again on every later ⌘F (the token
    // changes), so a prefilled selection — or the term already in the box — is
    // replaceable by just typing.
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, [focusToken]);

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey) onPrev();
      else onNext();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  const hasQuery = query.trim().length > 0;
  const noMatches = hasQuery && matchCount === 0 && !scope;

  return (
    <div
      ref={barRef}
      data-lane="end"
      data-edge="end"
      className="motion-menu absolute top-3 z-30 [--motion-origin:top_right] flex flex-col gap-1 rounded-lg border border-border bg-background/95 px-2 py-1.5 shadow-lg backdrop-blur supports-[backdrop-filter]:bg-background/80"
      style={{ ...NO_DRAG, right: FIND_BAR_EDGE + clearRight }}
      role="search"
    >
      <div className="flex items-center gap-1.5">
        <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={label}
          className="w-44 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
          aria-label={label}
          spellCheck={false}
          autoComplete="off"
        />
        <span
          className={`min-w-[3.75rem] shrink-0 text-right text-xs tabular-nums ${
            noMatches ? 'text-destructive' : 'text-muted-foreground'
          }`}
        >
          {noMatches ? 'No results' : hasQuery && matchCount !== null && !scope ? `${activeOrdinal}/${matchCount}` : ''}
        </span>
        <div className="flex items-center">
          <button
            type="button"
            onClick={onPrev}
            disabled={!matchCount}
            aria-label="Previous match"
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent"
          >
            <ChevronUp className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onNext}
            disabled={!matchCount}
            aria-label="Next match"
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close find"
            className="ml-0.5 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
      {scope === 'loaded-only' && (
        <div className="flex items-center gap-2 pl-5 text-xs text-muted-foreground">
          <span>No match in the loaded messages.</span>
          <button
            type="button"
            onClick={onSearchEarlier}
            className="rounded px-1 font-medium text-foreground hover:bg-muted"
          >
            Search earlier
          </button>
        </div>
      )}
      {scope === 'searching' && (
        <div role="status" className="flex items-center gap-1.5 pl-5 text-xs text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" />
          <span>Searching earlier messages…</span>
        </div>
      )}
    </div>
  );
}
