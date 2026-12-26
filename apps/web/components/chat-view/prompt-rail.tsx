'use client';

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { TranscriptPrompt } from '@/components/dashboard/session-transcript';
import {
  RAIL_MIN_PROMPTS,
  currentTurn,
  isTurnInView,
  railFraction,
  railHeight,
  railMarkCount,
  railMarkOf,
  railPromptAt,
  type VisibleRows,
} from '@/lib/prompt-rail';
import { cn } from '@/lib/utils';

function readVisibleRows(scroller: HTMLElement): VisibleRows | null {
  const view = scroller.getBoundingClientRect();
  let start: number | null = null;
  let end: number | null = null;
  // Virtuoso's row wrappers carry both attributes, in index order.
  for (const row of scroller.querySelectorAll<HTMLElement>('[data-item-index][data-known-size]')) {
    const box = row.getBoundingClientRect();
    if (box.height === 0 || box.bottom <= view.top) continue;
    if (box.top >= view.bottom) break;
    const index = Number(row.dataset.itemIndex);
    if (!Number.isInteger(index)) continue;
    start ??= index;
    end = index;
  }
  return start === null || end === null ? null : { start, end };
}

function sameRows(a: VisibleRows | null, b: VisibleRows | null): boolean {
  return a?.start === b?.start && a?.end === b?.end;
}

/**
 * Where the hover target sits in the lane, in px. Agent text starts 40px in
 * (the row's and the bubble's padding), so the target ends just short of it.
 */
const RAIL_INSET = 4;
const RAIL_WIDTH = 36;
const PREVIEW_WIDTH = 320;
const PREVIEW_GAP = 4;
const PREVIEW_RIGHT_MARGIN = 12;

function previewWidth(fromRailToRightEdge: number): number {
  const room = fromRailToRightEdge - RAIL_WIDTH - PREVIEW_GAP - PREVIEW_RIGHT_MARGIN;
  return Math.max(160, Math.min(PREVIEW_WIDTH, room));
}

function markScale(distance: number | null): string {
  if (distance === 0) return 'scale-x-100';
  if (distance === 1) return 'scale-x-75';
  if (distance === 2) return 'scale-x-[0.6]';
  return 'scale-x-50';
}

export interface PromptRailProps {
  prompts: TranscriptPrompt[];
  scroller: HTMLElement | null;
  /** In px from the transcript's left edge. */
  laneLeft: number;
  onJump: (prompt: TranscriptPrompt) => void;
  /** The rail floats over the transcript, so a wheel over it is handed on to scroll it. */
  onWheel: (event: WheelEvent) => void;
}

/** A mark per prompt down the left of the transcript: hovering one previews its turn, clicking jumps to it. */
export function PromptRail({ prompts, scroller, laneLeft, onJump, onWheel }: PromptRailProps) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });
  const [visible, setVisible] = useState<VisibleRows | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const scheduleRef = useRef<() => void>(() => {});

  useEffect(() => {
    const transcript = box?.parentElement;
    if (!transcript) return;
    const measure = () => setArea({ width: transcript.clientWidth, height: transcript.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(transcript);
    return () => observer.disconnect();
  }, [box]);

  useEffect(() => {
    if (!scroller) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const next = readVisibleRows(scroller);
      setVisible((previous) => (sameRows(previous, next) ? previous : next));
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(measure);
    };
    scheduleRef.current = schedule;
    schedule();
    scroller.addEventListener('scroll', schedule, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(scroller);
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener('scroll', schedule);
      observer.disconnect();
      scheduleRef.current = () => {};
    };
  }, [scroller]);

  // A new or growing message moves rows without scrolling.
  useEffect(() => scheduleRef.current(), [prompts]);

  const promptRows = useMemo(() => prompts.map((prompt) => prompt.itemIndex), [prompts]);
  const count = prompts.length;
  if (count < RAIL_MIN_PROMPTS) return null;

  const left = laneLeft + RAIL_INSET;
  const height = railHeight(count, area.height);
  const markCount = railMarkCount(count, height);
  const marks = Array.from({ length: markCount }, () => ({ key: '', inView: false }));
  prompts.forEach((prompt, position) => {
    const mark = marks[railMarkOf(position, count, markCount)];
    if (!mark) return;
    mark.key ||= prompt.key;
    if (isTurnInView(promptRows, position, visible)) mark.inView = true;
  });
  const shown = active !== null && active < count ? active : null;
  const shownMark = shown === null ? null : railMarkOf(shown, count, markCount);
  const preview = shown === null ? null : prompts[shown];

  const promptAt = (clientY: number): number | null => {
    const rail = railRef.current;
    if (!rail) return null;
    const bounds = rail.getBoundingClientRect();
    return railPromptAt(clientY - bounds.top, bounds.height, count);
  };

  const jump = (position: number | null) => {
    const prompt = position === null ? undefined : prompts[position];
    if (prompt) onJump(prompt);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const from = shown ?? currentTurn(promptRows, visible) ?? count - 1;
    const move: Partial<Record<string, number>> = {
      ArrowUp: Math.max(0, from - 1),
      ArrowDown: Math.min(count - 1, from + 1),
      Home: 0,
      End: count - 1,
    };
    const target = move[event.key];
    if (target !== undefined) {
      event.preventDefault();
      setActive(target);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      jump(shown);
    } else if (event.key === 'Escape' && shown !== null) {
      event.preventDefault();
      event.stopPropagation();
      setActive(null);
    }
  };

  return (
    <div
      ref={setBox}
      data-lane="start"
      data-edge="start"
      className="pointer-events-none absolute inset-y-0 z-20 hidden pointer-fine:block"
      style={{ left, width: RAIL_WIDTH }}
    >
      {area.height > 0 && (
        <div
          ref={railRef}
          className="pointer-events-auto absolute inset-x-0 top-1/2 -translate-y-1/2"
          style={{ height }}
          onWheel={(event) => onWheel(event.nativeEvent)}
        >
          {marks.map((mark, index) => {
            const distance = shownMark === null ? null : Math.abs(index - shownMark);
            return (
              <span
                key={mark.key || index}
                aria-hidden="true"
                className={cn(
                  'pointer-events-none absolute left-2 h-0.5 w-5 origin-left -translate-y-1/2 rounded-full transition-[scale,background-color] duration-150',
                  markScale(distance),
                  distance === 0
                    ? 'bg-foreground'
                    : mark.inView
                      ? 'bg-foreground/50'
                      : 'bg-muted-foreground/30',
                )}
                style={{ top: `${railFraction(index, markCount) * 100}%` }}
              />
            );
          })}
          <button
            type="button"
            aria-label={preview ? `Jump to prompt: ${preview.prompt}` : 'Jump to a prompt'}
            className="absolute inset-x-0 -inset-y-2 cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
            // Keeps a click from taking focus, and with it the focus ring.
            onMouseDown={(event) => event.preventDefault()}
            onMouseMove={(event) => {
              if (event.buttons === 0) setActive(promptAt(event.clientY));
            }}
            onMouseLeave={() => setActive(null)}
            onClick={(event) => {
              // A keyboard press arrives as a click too; onKeyDown has it.
              if (event.detail !== 0) jump(promptAt(event.clientY));
            }}
            onFocus={() => setActive((current) => current ?? currentTurn(promptRows, visible) ?? count - 1)}
            onBlur={() => setActive(null)}
            onKeyDown={handleKeyDown}
          />
          {preview && shown !== null && (
            <div
              className="pointer-events-none absolute left-full -translate-y-1/2 rounded-xl border border-border bg-popover px-3 py-2.5 text-popover-foreground shadow-lg"
              style={{
                top: `${railFraction(shown, count) * 100}%`,
                marginLeft: PREVIEW_GAP,
                width: previewWidth(area.width - left),
              }}
            >
              <p className={cn('truncate text-sm font-medium leading-5', !preview.prompt && 'text-muted-foreground')}>
                {preview.prompt || 'Empty message'}
              </p>
              {preview.reply && (
                <p className="mt-1 line-clamp-3 text-sm leading-5 text-muted-foreground">{preview.reply}</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
