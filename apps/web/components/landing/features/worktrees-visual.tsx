'use client';

import { useState } from 'react';
import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import { cn } from '@/lib/utils';
import type { AgentId, DemoPr } from '../live-demo/demo-state';
import { AgentMark, DiffCount, PrMark } from '../live-demo/parts';
import { useAutoplay } from './use-autoplay';

type Stage = 'working' | 'open' | 'merged';
type Lane = { branch: string; agent: AgentId; plus: number; minus: number; pr: Omit<DemoPr, 'state'> };

/** Top to bottom. Each leaves main after the one above it and comes back before, so no two lines cross. */
const LANES: Lane[] = [
  { branch: 'quote-replies', agent: 'claude', plus: 28, minus: 1, pr: { number: 412, title: 'Quote part of a reply' } },
  { branch: 'fix-reconnect', agent: 'opencode', plus: 8, minus: 1, pr: { number: 409, title: 'Reconnect after the laptop sleeps' } },
  { branch: 'faster-sync', agent: 'codex', plus: 46, minus: 19, pr: { number: 398, title: 'Speed up the first sync' } },
];
const START: Stage[] = ['working', 'open', 'merged'];

const MAIN_Y = 87;
const laneY = (i: number) => 17 + i * 23;
const leavesAt = (i: number) => 4 + i * 5.5;
const returnsAt = (i: number) => 96 - i * 5.5;
const TURN = 7;

const LINE: Record<Stage, string> = { working: 'stroke-white/80', open: 'stroke-[#4ade80]', merged: 'stroke-[#c4a5ff]' };
const DOT: Record<Stage, string> = { working: 'bg-white', open: 'bg-[#4ade80]', merged: 'bg-[#c4a5ff]' };
const SAYS: Record<Stage, string> = { working: 'Working', open: 'Merge', merged: 'Merged' };

/** Branches that leave main and come back to it. */
export function WorktreesVisual() {
  const [stages, setStages] = useState(START);
  // By the time one is merged, the agent above it has opened its pull request.
  const merge = (lane: number) => setStages(stages.map((stage, i) => (i === lane ? 'merged' : i === lane - 1 ? 'open' : stage)));
  const { show } = useAutoplay<HTMLDivElement>(3000, () => {
    const open = stages.indexOf('open');
    if (open < 0) setStages(START);
    else merge(open);
  });
  return (
    <div {...show} className="absolute inset-0">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden className="absolute inset-0 h-full w-full" fill="none" strokeWidth="2.5">
        <path d={`M0 ${MAIN_Y} H100`} vectorEffect="non-scaling-stroke" className="stroke-white" />
        {LANES.map(({ branch }, i) => {
          const from = leavesAt(i);
          return (
            <path
              key={branch}
              d={`M${from} ${MAIN_Y} C ${from + TURN * 0.7} ${MAIN_Y}, ${from + TURN * 0.3} ${laneY(i)}, ${from + TURN} ${laneY(i)} H 70`}
              vectorEffect="non-scaling-stroke"
              className={cn('transition-[stroke] duration-700', LINE[stages[i]])}
            />
          );
        })}
      </svg>
      {LANES.map(({ branch }, i) => (
        <svg
          key={branch}
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden
          className="absolute inset-0 h-full w-full transition-[clip-path] duration-1000 ease-out"
          style={{ clipPath: `inset(0 ${stages[i] === 'merged' ? 0 : 25}% 0 0)` }}
          fill="none"
          strokeWidth="2.5"
        >
          <path
            d={`M74 ${laneY(i)} H ${returnsAt(i) - TURN} C ${returnsAt(i) - TURN * 0.3} ${laneY(i)}, ${returnsAt(i) - TURN * 0.7} ${MAIN_Y}, ${returnsAt(i)} ${MAIN_Y}`}
            vectorEffect="non-scaling-stroke"
            className={LINE.merged}
          />
        </svg>
      ))}

      <span className="absolute -translate-y-1/2 rounded-full bg-white px-3 py-1 text-[13px] font-medium text-slate-950 shadow-lg" style={{ left: '34%', top: `${MAIN_Y}%` }}>
        main
      </span>
      {LANES.map(({ branch }, i) => (
        <span key={branch}>
          <span className={cn('absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full ring-4 ring-black/15 transition-colors duration-700', DOT[stages[i]])} style={{ left: `${leavesAt(i)}%`, top: `${MAIN_Y}%` }} />
          <span
            className={cn(
              'absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full ring-4 ring-black/15 transition-[scale,opacity] duration-300',
              DOT.merged,
              stages[i] === 'merged' ? 'delay-700' : 'scale-0 opacity-0',
            )}
            style={{ left: `${returnsAt(i)}%`, top: `${MAIN_Y}%` }}
          />
        </span>
      ))}

      {LANES.map(({ branch, agent, plus, minus, pr }, i) => {
        const stage = stages[i];
        return (
          <div
            key={branch}
            className="site-app absolute left-[21%] right-[21%] flex h-14 -translate-y-1/2 items-center gap-2.5 rounded-2xl bg-card px-3.5 text-[13px] text-foreground shadow-[0_18px_40px_-14px_rgb(5_15_45/0.65)] sm:left-[24%] sm:right-[23%] sm:h-16 sm:gap-3 sm:px-4.5 sm:text-[15px]"
            style={{ top: `${laneY(i)}%` }}
          >
            <AgentMark agent={agent} size={18} />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{branch}</span>
              <span className="hidden text-xs sm:block"><DiffCount plus={plus} minus={minus} /></span>
            </span>
            {stage === 'working' ? (
              <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground"><WorkingSpinner size={14} /><span className="hidden sm:inline">{SAYS.working}</span></span>
            ) : (
              <button
                key={stage}
                type="button"
                disabled={stage === 'merged'}
                aria-label={stage === 'open' ? `Merge #${pr.number}` : `#${pr.number} is merged`}
                onClick={() => merge(i)}
                className={cn(
                  'site-pop flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium',
                  stage === 'open'
                    ? 'cursor-pointer bg-[#1a7f37]/12 text-[#1a7f37] transition-colors hover:bg-[#1a7f37]/22 dark:bg-[#3fb950]/18 dark:text-[#56d364]'
                    : 'bg-[#8250df]/12 text-[#8250df] dark:bg-[#a371f7]/18 dark:text-[#c4a5ff]',
                )}
              >
                <PrMark pr={{ ...pr, state: stage }} className="size-3.5" />
                <span className="hidden sm:inline">{SAYS[stage]}</span>
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
