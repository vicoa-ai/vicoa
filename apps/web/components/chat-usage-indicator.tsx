'use client';

import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { Button } from '@/components/ui/button';
import { UsageRing } from '@/components/usage/usage-ring';
import type { SessionUsage, SessionUsageWindow } from '@/lib/backend-api';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import {
  deriveUsageView,
  formatCost,
  formatReset,
  formatTokens,
} from '@/lib/usage-view';

/**
 * Compact context-window ring + usage card for the chat composer, shown on
 * hover (a tap on a touch screen).
 *
 * The ring shows the per-conversation context fill (used / max tokens); the
 * card breaks out the account's session/weekly rate-limit windows and any
 * credit balance. Data comes in-band from the agent (Claude + Codex) via
 * `instance_metadata.usage` — see plans/todos/usage-indicators.md.
 *
 * The in-band rate-limit windows only refresh when a turn completes, so they
 * go stale (or never appear) on idle sessions. When `fetchLimits` is provided
 * (Claude sessions with a reachable machine), opening the card fetches a
 * fresh snapshot from the machine's daemon and overlays it; `fetchOnMount`
 * additionally fetches as soon as the component mounts — used on the
 * new-session page, where there is no session (and no in-band usage) yet.
 *
 * Renders nothing until there's something worth showing, so the composer stays
 * clean for agents/sessions that don't report usage. Presentation logic lives
 * in `lib/usage-view.ts` (unit-tested); this file is rendering only.
 */

// Client-side spacing between daemon fetches. The daemon caches for 30s too;
// this just avoids pointless RPC round-trips on rapid card toggling.
const FETCH_INTERVAL_MS = 30_000;

// The indicator is intentionally monochrome: the ring and every meter use one
// neutral tone regardless of fill, so a high context/limit reading never turns
// the composer amber or red.
//
// A null ring percent draws the track alone: the agent reported a token count
// but no window size, so there is nothing honest to fill. An empty ring still
// reads as "usage lives here" and opens the card with the count; a bare
// "16k" in the icon slot read as a mystery number.

function WindowBar({ window }: { window: SessionUsageWindow }) {
  const pct = Math.max(0, Math.min(100, window.used_pct));
  const reset = formatReset(window.resets_at);
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-muted-foreground">{window.label}</span>
        <span className="flex items-baseline gap-1.5">
          <span className="text-muted-foreground">{Math.round(pct)}%</span>
          {reset && <span className="text-muted-foreground/60">{reset}</span>}
        </span>
      </div>
      <div className="h-1 w-full overflow-hidden rounded-full bg-foreground/10">
        <div className="h-full rounded-full bg-muted-foreground" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export interface ChatUsageHandle {
  show: () => void;
}

export interface FreshStart {
  start: () => void;
  /** Why not right now, in a word or two. */
  blocked: string | null;
}

export interface ChatUsageIndicatorProps {
  ref?: Ref<ChatUsageHandle>;
  usage?: SessionUsage | null;
  /** Fetches fresh rate-limit windows from the machine's daemon; null = keep stale. */
  fetchLimits?: () => Promise<SessionUsageWindow[] | null>;
  /** Also fetch immediately on mount (new-session page: no in-band usage exists). */
  fetchOnMount?: boolean;
  /** Offered beside the token count: an agent's chat goes on for good, so its
   *  context does fill up. */
  freshStart?: FreshStart | null;
}

export function ChatUsageIndicator({
  ref,
  usage,
  fetchLimits,
  fetchOnMount = false,
  freshStart = null,
}: ChatUsageIndicatorProps) {
  const [open, setOpen] = useState(false);
  // Fresh windows from the daemon override the (possibly stale) in-band ones.
  const [freshWindows, setFreshWindows] = useState<SessionUsageWindow[] | null>(null);
  const [isFetching, setIsFetching] = useState(false);
  const lastFetchAtRef = useRef(0);

  // No cancellation on purpose: under dev StrictMode the mount effect runs
  // twice, and cancelling run #1 while the throttle blocks run #2 discarded
  // the only fetch — leaving the indicator permanently hidden on the
  // new-session page. A late resolution is harmless (React 18 no-ops setState
  // after unmount, and machine switches remount via `key`).
  const refreshLimits = useCallback(() => {
    if (!fetchLimits) return;
    const now = Date.now();
    if (now - lastFetchAtRef.current < FETCH_INTERVAL_MS) return;
    lastFetchAtRef.current = now;
    setIsFetching(true);
    void fetchLimits()
      .then((windows) => {
        if (windows) setFreshWindows(windows);
      })
      .finally(() => {
        setIsFetching(false);
      });
  }, [fetchLimits]);

  useEffect(() => {
    if (fetchOnMount) refreshLimits();
  }, [fetchOnMount, refreshLimits]);

  const effectiveUsage = useMemo<SessionUsage | null | undefined>(() => {
    if (!freshWindows) return usage;
    return {
      ...(usage ?? {}),
      limits: {
        windows: freshWindows,
        credits: usage?.limits?.credits ?? null,
      },
    };
  }, [usage, freshWindows]);

  const view = useMemo(() => deriveUsageView(effectiveUsage), [effectiveUsage]);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) refreshLimits();
  };
  useImperativeHandle(ref, () => ({ show: () => handleOpenChange(true) }));

  // Left open, the card would pop up once a later turn reports some usage.
  const nothingToShow = open && !isFetching && !view.hasAnything;
  useEffect(() => {
    if (!nothingToShow) return;
    setOpen(false);
    toast.error('No usage to show', { description: 'Nothing has been reported yet. Try again in a moment.' });
  }, [nothingToShow]);

  // A touch screen has no hover, so there a tap opens and closes the card.
  const lastPointerRef = useRef<string>('mouse');

  if (!view.hasAnything) return null;

  // What the collapsed chip shows: prefer the context ring, else the tightest
  // limit, else (a token count with no known window) the empty track.
  const triggerPct = view.contextPct ?? view.tightest;

  return (
    <HoverCard open={open} onOpenChange={handleOpenChange} openDelay={150} closeDelay={150}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          aria-label="Usage"
          onPointerDown={(e) => {
            lastPointerRef.current = e.pointerType;
          }}
          onClick={() => {
            if (lastPointerRef.current === 'touch') handleOpenChange(!open);
          }}
          // Circular icon-button shape so the click/hover highlight matches
          // the neighbouring interrupt / send icon buttons.
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted-foreground/10 hover:text-foreground"
        >
          <UsageRing pct={triggerPct} size={18} />
        </button>
      </HoverCardTrigger>
      <HoverCardContent
        align="start"
        side="top"
        className="w-72 space-y-3 p-3 font-mono text-xs bg-menu border-foreground/15 shadow-xl rounded-xl"
      >
        <div className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground/60">
          <span>Usage</span>
          {isFetching && <span>Refreshing…</span>}
        </div>
        {view.context && (
          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-foreground">Context window</span>
              {view.contextPct !== null && (
                <span className="text-muted-foreground">
                  {Math.round(view.contextPct)}%
                </span>
              )}
            </div>
            {view.contextPct !== null && (
              <div className="h-1 w-full overflow-hidden rounded-full bg-foreground/10">
                <div
                  className="h-full rounded-full bg-muted-foreground"
                  style={{ width: `${view.contextPct}%` }}
                />
              </div>
            )}
            <div className="flex items-center justify-between gap-2 text-muted-foreground">
              <div className={cn('flex flex-1', freshStart ? 'flex-col' : 'items-baseline justify-between gap-2')}>
                <span>
                  {formatTokens(view.context.used_tokens)}
                  {view.context.max_tokens ? ` / ${formatTokens(view.context.max_tokens)} tokens` : ' tokens'}
                </span>
                {view.context.cost_usd != null && (
                  <span className="text-muted-foreground/70">Session cost {formatCost(view.context.cost_usd)}</span>
                )}
              </div>
              {freshStart && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-6 cursor-pointer px-2 text-xs"
                  disabled={freshStart.blocked !== null}
                  title={freshStart.blocked ?? 'Clear the context and carry on in this chat'}
                  onClick={() => {
                    setOpen(false);
                    freshStart.start();
                  }}
                >
                  Start fresh
                </Button>
              )}
            </div>
          </div>
        )}

        {view.windows.length > 0 && (
          <div className="space-y-2 border-t border-foreground/10 pt-3">
            {view.windows.map((w) => (
              <WindowBar key={w.id} window={w} />
            ))}
          </div>
        )}

        {view.credits && (
          <div className="flex items-baseline justify-between gap-2 border-t border-foreground/10 pt-3">
            <span className="text-muted-foreground">Credits</span>
            <span className="text-foreground">${view.credits.remaining.toFixed(2)} left</span>
          </div>
        )}
      </HoverCardContent>
    </HoverCard>
  );
}
