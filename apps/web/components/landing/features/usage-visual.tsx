'use client';

import { useState } from 'react';
import { cn } from '@/lib/utils';
import type { AgentId } from '../live-demo/demo-state';
import { AgentMark } from '../live-demo/parts';
import { useAutoplay } from './use-autoplay';

const WINDOWS = ['5-hour limit', 'Weekly limit'];
const PLANS: { agent: AgentId; name: string; limits: { left: number; resets: string }[] }[] = [
  { agent: 'claude', name: 'Claude', limits: [{ left: 62, resets: 'Resets in 2h 14m' }, { left: 39, resets: 'Resets on Monday' }] },
  { agent: 'codex', name: 'Codex', limits: [{ left: 88, resets: 'Resets in 4h 5m' }, { left: 26, resets: 'Resets on Thursday' }] },
];

/** What is left of each plan, as a ring. */
export function UsageVisual() {
  const [shown, setShown] = useState(0);
  const { show } = useAutoplay<HTMLDivElement>(3600, () => setShown((shown + 1) % WINDOWS.length));
  return (
    <div {...show} className="dark absolute inset-0 flex flex-col items-center justify-center gap-7 px-5 text-white sm:gap-9">
      <div className="flex rounded-full border border-white/15 bg-white/10 p-1 text-[13px] backdrop-blur-md sm:text-sm">
        {WINDOWS.map((name, i) => (
          <button key={name} type="button" aria-pressed={shown === i} onClick={() => setShown(i)} className={cn('cursor-pointer rounded-full px-4 py-1.5 transition-colors duration-300', shown === i ? 'bg-white text-slate-950' : 'text-white/75 hover:text-white')}>
            {name}
          </button>
        ))}
      </div>
      <div className="flex gap-8 sm:gap-16">
        {PLANS.map(({ agent, name, limits }) => (
          <div key={agent} className="flex flex-col items-center text-center">
            <span className="relative flex size-32 items-center justify-center rounded-full bg-[#081129]/45 backdrop-blur-sm sm:size-44">
              <svg viewBox="0 0 100 100" aria-hidden className="absolute inset-0 -rotate-90 overflow-visible" fill="none" strokeWidth="5" strokeLinecap="round">
                <circle cx="50" cy="50" r="46" className="stroke-white/12" />
                <circle
                  cx="50" cy="50" r="46" pathLength={100} strokeDasharray="100" strokeDashoffset={100 - limits[shown].left}
                  className="stroke-[#8fc7ff] drop-shadow-[0_0_5px_rgb(120_190_255/0.75)] transition-[stroke-dashoffset] duration-1000 ease-[cubic-bezier(0.22,1,0.36,1)]"
                />
              </svg>
              <span className="leading-none">
                <span key={shown} className="site-fade block text-4xl tabular-nums tracking-[-0.04em] sm:text-[3.4rem]">{limits[shown].left}%</span>
                <span className="mt-1.5 block text-[13px] text-white/65 sm:text-sm">left</span>
              </span>
            </span>
            <p className="mt-5 flex items-center gap-2 text-[15px] sm:text-base"><AgentMark agent={agent} size={16} />{name}</p>
            <p className="mt-1 text-[13px] text-white/65 sm:text-sm">{limits[shown].resets}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
