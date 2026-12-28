'use client';

import { Fragment, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import Link from 'next/link';
import { RotateCw, Settings2 } from 'lucide-react';

import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { RollingNumber } from '@/components/ui/rolling-number';
import { UsageBar } from '@/components/usage/usage-bar';
import { UsageAccounts } from '@/components/usage/usage-cards';
import { UsageRing } from '@/components/usage/usage-ring';
import { useGlobalUsage } from '@/lib/contexts/global-usage-context';
import {
  describeSidebarLine,
  percentFor,
  sidebarLine,
  sidebarWindowKeys,
  type SidebarLineProvider,
  type UsagePercentMode,
} from '@/lib/global-usage';
import { useFadeOnChange } from '@/lib/hooks/use-fade-on-change';
import { useNow } from '@/lib/hooks/use-session-liveness';
import { useSidebarNavItemShown } from '@/lib/sidebar-nav-pref';
import { DESKTOP_SIDEBAR, useSidebarWidth, WEB_SIDEBAR } from '@/lib/sidebar-width';
import { useUsagePrefs } from '@/lib/usage-prefs';
import { cn } from '@/lib/utils';

const IS_DESKTOP = process.env.NEXT_PUBLIC_VICOA_DESKTOP === '1';

export const USAGE_SETTINGS_HREF = '/dashboard/settings?tab=usage';

const LINE_ROW = 'flex w-full min-w-0 items-center rounded-md px-2 py-1.5 text-xs text-muted-foreground';

/**
 * The sidebar's plan usage: the windows ticked in Settings → Usage, across
 * every online machine, so it answers "how much Claude do I have left"
 * without opening a session.
 *
 * Renders nothing until a window on the line has data (no machine online, no
 * agent signed in, an API-key setup with no plan, every window unticked), and
 * nothing when switched off in Settings, in which case nothing is fetched
 * either.
 */
export function SidebarUsage({ className }: { className?: string }) {
  const shown = useSidebarNavItemShown('usage');
  const { groups, fetching, refresh } = useGlobalUsage(shown === true);
  const { sidebarWindows, percentMode } = useUsagePrefs();
  const [open, setOpen] = useState(false);
  const now = useNow();

  const line = sidebarLine(groups, sidebarWindowKeys(sidebarWindows, groups));
  if (!shown || line.length === 0) return null;

  const described = describeSidebarLine(line, percentMode);

  return (
    <div className={cn('shrink-0', className)}>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) refresh();
        }}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            title={`Usage: ${described}`}
            aria-label={`Plan usage: ${described}`}
            className={cn(
              LINE_ROW,
              'cursor-pointer transition-colors hover:bg-foreground/[0.06] hover:text-foreground dark:hover:bg-foreground/10',
            )}
          >
            <AdaptiveLine line={line} percentMode={percentMode} />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          side="top"
          sideOffset={6}
          className="w-[360px] max-w-[calc(100vw-1rem)] overflow-hidden rounded-xl border-foreground/15 bg-menu p-0 font-mono shadow-xl"
        >
          <div className="flex items-center gap-2 border-b border-foreground/10 py-2 pl-4 pr-2">
            <span className="flex-1 text-xs text-foreground">Usage</span>
            <button
              type="button"
              onClick={refresh}
              disabled={fetching}
              aria-label="Refresh usage"
              title="Refresh"
              className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/10 hover:text-foreground disabled:cursor-not-allowed"
            >
              <RotateCw className={cn('h-3.5 w-3.5', fetching && 'animate-spin')} />
            </button>
            <Link
              href={USAGE_SETTINGS_HREF}
              onClick={() => setOpen(false)}
              aria-label="Usage settings"
              title="Usage settings: choose what the sidebar shows"
              className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
            >
              <Settings2 className="h-3.5 w-3.5" />
            </Link>
          </div>
          <div className="custom-scrollbar max-h-[min(70vh,560px)] overflow-y-auto">
            <UsageAccounts groups={groups} now={now} percentMode={percentMode} variant="popover" />
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

/** What each sidebar pads the line with. */
const LINE_INSET = IS_DESKTOP ? 'p-2' : 'p-1';

/**
 * A picture of the line for Settings → Usage, as wide as the user's sidebar so
 * that it takes the same layout. Unlike the sidebar, which leaves an empty line
 * out, it says that nothing is ticked.
 */
export function SidebarUsagePreview({
  line,
  chosen,
  percentMode,
  waiting,
}: {
  line: SidebarLineProvider[];
  /** The ticks as saved: only the user changes them, so a change fades the line in again. */
  chosen: readonly string[] | null;
  percentMode: UsagePercentMode;
  /** More limits may still arrive, a ticked one among them. */
  waiting: boolean;
}) {
  const [width] = useSidebarWidth(IS_DESKTOP ? DESKTOP_SIDEBAR : WEB_SIDEBAR);
  const rowRef = useRef<HTMLDivElement>(null);
  useFadeOnChange(rowRef, chosen === null ? 'default' : chosen.join());

  const empty = line.length === 0;
  const mayFill = waiting && chosen?.length !== 0;
  const described = !empty
    ? describeSidebarLine(line, percentMode)
    : mayFill
      ? 'checking your machines'
      : 'nothing ticked to show';
  return (
    <div
      role="img"
      aria-label={`Sidebar preview: ${described}`}
      className="max-w-full select-none rounded-md border border-border bg-surface-nav font-mono"
    >
      {/* Less the 1px the sidebar's edge takes. */}
      <div style={{ width: width - 1 }} className={cn('max-w-full', LINE_INSET)}>
        <div ref={rowRef} className={cn(LINE_ROW, 'min-h-7')}>
          {!empty && <AdaptiveLine line={line} percentMode={percentMode} />}
          {empty && !mayFill && (
            <span className="text-muted-foreground/60">Nothing ticked to show</span>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * How much the line has room for, richest first; `highest` keeps each
 * provider's highest window only, so no provider is cut off.
 */
const LAYOUTS = ['named-bars', 'bars', 'named-rings', 'rings', 'numbers', 'highest'] as const;
type LineLayout = (typeof LAYOUTS)[number];

function AdaptiveLine({ line, percentMode }: { line: SidebarLineProvider[]; percentMode: UsagePercentMode }) {
  const boxRef = useRef<HTMLSpanElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const layout = useFittingLayout(boxRef, measureRef);
  return (
    <span ref={boxRef} className="relative flex min-w-0 flex-1 overflow-hidden">
      <LineItems line={line} percentMode={percentMode} layout={layout} />
      <span ref={measureRef} aria-hidden className="pointer-events-none invisible absolute left-0 top-0 flex flex-col">
        {LAYOUTS.map((candidate) => (
          <span key={candidate} className="w-max">
            <LineItems line={line} percentMode={percentMode} layout={candidate} measuring />
          </span>
        ))}
      </span>
    </span>
  );
}

function useFittingLayout(
  boxRef: RefObject<HTMLSpanElement | null>,
  measureRef: RefObject<HTMLSpanElement | null>,
): LineLayout {
  const [layout, setLayout] = useState<LineLayout>('named-rings');
  useLayoutEffect(() => {
    const box = boxRef.current;
    const copies = measureRef.current;
    if (!box || !copies) return;
    const measure = () => {
      const room = box.clientWidth;
      const widths = Array.from(copies.children, (copy) => (copy as HTMLElement).offsetWidth);
      const fits = LAYOUTS.findIndex((_, i) => (widths[i] ?? Infinity) <= room);
      setLayout(LAYOUTS[fits === -1 ? LAYOUTS.length - 1 : fits]);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    for (const copy of Array.from(copies.children)) observer.observe(copy);
    return () => observer.disconnect();
  }, [boxRef, measureRef]);
  return layout;
}

function highestOnly(windows: SidebarLineProvider['windows']): SidebarLineProvider['windows'] {
  return windows.reduce<SidebarLineProvider['windows']>(
    (kept, w) => (kept.length === 0 || w.usedPct > kept[0].usedPct ? [w] : kept),
    [],
  );
}

/** The unseen copies that are measured keep still: their widths pick the layout. */
function Percent({ pct, measuring }: { pct: number; measuring: boolean }) {
  return measuring ? <>{Math.round(pct)}%</> : <RollingNumber value={Math.round(pct)} suffix="%" />;
}

function LineItems({
  line,
  percentMode,
  layout,
  measuring = false,
}: {
  line: SidebarLineProvider[];
  percentMode: UsagePercentMode;
  layout: LineLayout;
  measuring?: boolean;
}) {
  if (layout === 'named-bars' || layout === 'bars') {
    return <BarItems line={line} percentMode={percentMode} named={layout === 'named-bars'} measuring={measuring} />;
  }
  const compact = layout === 'numbers' || layout === 'highest';
  return (
    <span className={cn('flex items-center whitespace-nowrap', compact ? 'gap-2' : 'gap-3')}>
      {line.map((provider) => (
        <span key={provider.provider} className={cn('flex items-center', compact ? 'gap-1' : 'gap-1.5')}>
          <AgentTypeIcon agentTypeName={provider.provider} size={12} whiteForOpenAI />
          {(layout === 'highest' ? highestOnly(provider.windows) : provider.windows).map((w) => {
            const pct = percentFor(w.usedPct, percentMode);
            return (
              <span key={w.key} className="flex items-center gap-1">
                {!compact && <UsageRing pct={pct} size={12} />}
                <span className="tabular-nums">
                  <Percent pct={pct} measuring={measuring} />
                </span>
                {layout === 'named-rings' && <span className="text-muted-foreground/60">{w.short}</span>}
              </span>
            );
          })}
        </span>
      ))}
    </span>
  );
}

/**
 * Siblings in one row, not grouped per provider, so every bar takes an equal
 * share of the room the text leaves.
 */
function BarItems({
  line,
  percentMode,
  named,
  measuring,
}: {
  line: SidebarLineProvider[];
  percentMode: UsagePercentMode;
  named: boolean;
  measuring: boolean;
}) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5 whitespace-nowrap">
      {line.map((provider, p) => (
        <Fragment key={provider.provider}>
          <AgentTypeIcon
            agentTypeName={provider.provider}
            size={12}
            whiteForOpenAI
            className={cn(p > 0 && 'ml-1.5')}
          />
          {provider.windows.map((w, i) => {
            const pct = percentFor(w.usedPct, percentMode);
            return (
              <Fragment key={w.key}>
                {named && <span className={cn('text-muted-foreground/60', i > 0 && 'ml-1')}>{w.short}</span>}
                <UsageBar
                  pct={pct}
                  className={cn('h-1', measuring ? 'w-8' : 'min-w-8 flex-1', !named && i > 0 && 'ml-1')}
                />
                <span className="tabular-nums">
                  <Percent pct={pct} measuring={measuring} />
                </span>
              </Fragment>
            );
          })}
        </Fragment>
      ))}
    </span>
  );
}
