'use client';

import { useEffect, useState } from 'react';
import { ListTodo } from 'lucide-react';
import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import { cn } from '@/lib/utils';
import type { AgentId, DemoPr } from '../live-demo/demo-state';
import { AgentMark, PrMark } from '../live-demo/parts';
import { useAutoplay } from './use-autoplay';

type Automation = { title: string; schedule: string; agent: AgentId; /** In hours since the evening began. */ at: number; pr?: DemoPr; made: string };

const EVENING = 9;
const NIGHT = 12;
const AUTOMATIONS: Automation[] = [
  { title: 'Build the next task', schedule: 'Every night at 11:00 PM', agent: 'codex', at: 2, pr: { number: 416, title: '', state: 'open' }, made: '#416 Keep drafts' },
  { title: 'Ship one growth idea', schedule: 'Every night at 2:00 AM', agent: 'claude', at: 5, pr: { number: 93, title: '', state: 'open' }, made: '#93 A page for couples' },
  { title: 'Read new store reviews', schedule: 'Every day at 7:00 AM', agent: 'opencode', at: 10, made: 'Two new tasks' },
];

const clock = (hour: number) => `${((EVENING + hour - 1) % 12) + 1}:00`;
const half = (hour: number) => (hour < NIGHT - EVENING ? 'PM' : 'AM');
/** Where an hour is on the ring, in percent, with nine o'clock on the left. */
const place = (hour: number) => {
  const angle = Math.PI + (hour / NIGHT) * 2 * Math.PI;
  return { left: `${50 + 46 * Math.cos(angle)}%`, top: `${50 + 46 * Math.sin(angle)}%` };
};

/** One night on a clock, and what ran in it. */
export function ScheduleVisual() {
  const [hour, setHour] = useState(0);
  const [rest, setRest] = useState(0);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const { show, held } = useAutoplay<HTMLDivElement>(1000, () => {
    if (hour < NIGHT) return setHour(hour + 1);
    if (rest < 3) return setRest(rest + 1);
    setRest(0);
    setHour(0);
  });
  const active = AUTOMATIONS.filter((a) => !off.has(a.title));
  const running = active.some((a) => a.at === hour);
  // Once someone has taken over the clock stands still, except that a run still ends.
  useEffect(() => {
    if (!held || !running) return;
    const timer = setTimeout(() => setHour((now) => now + 1), 1500);
    return () => clearTimeout(timer);
  }, [held, running]);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) setHour(NIGHT);
  }, []);
  const done = active.filter((a) => a.at < hour).length;
  return (
    <div {...show} className="dark absolute inset-0 flex flex-col items-center justify-center gap-5 px-4 text-white @2xl:flex-row @2xl:gap-12 @2xl:px-12">
      <div className="relative flex size-32 shrink-0 items-center justify-center rounded-full bg-[#081129]/45 backdrop-blur-sm @2xl:size-[17.5rem]">
        <svg viewBox="0 0 100 100" aria-hidden className="absolute inset-0 rotate-180 overflow-visible" fill="none" strokeWidth="2.6" strokeLinecap="round">
          <circle cx="50" cy="50" r="46" className="stroke-white/12" />
          <circle
            cx="50" cy="50" r="46" pathLength={NIGHT} strokeDasharray={NIGHT} strokeDashoffset={NIGHT - hour}
            className={cn('stroke-[#8fc7ff] drop-shadow-[0_0_4px_rgb(120_190_255/0.75)] transition-[stroke-dashoffset] duration-1000 ease-linear', hour === 0 && 'opacity-0')}
          />
        </svg>
        {AUTOMATIONS.map(({ title, agent, at }) => (
          <button
            key={title}
            type="button"
            aria-label={`Go to ${clock(at)} ${half(at)}`}
            onClick={() => setHour(at)}
            style={place(at)}
            className={cn(
              'absolute flex size-7 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border transition-[background-color,border-color,scale,opacity] duration-500 @2xl:size-11',
              hour >= at && !off.has(title) ? 'border-[#8fc7ff] bg-[#17356f]' : 'border-white/20 bg-[#0d1838]',
              hour === at && !off.has(title) && 'scale-115',
              off.has(title) && 'opacity-45',
            )}
          >
            <AgentMark agent={agent} size={15} />
          </button>
        ))}
        <span className="text-center leading-none">
          <span className="block text-3xl tabular-nums tracking-[-0.04em] @2xl:text-6xl">{clock(hour)}</span>
          <span className="mt-1.5 block text-xs text-white/65 @2xl:mt-3 @2xl:text-[15px]">
            {hour === 0 ? 'Good night' : hour === NIGHT ? 'Good morning' : done > 0 ? `${done} of ${active.length} done` : half(hour)}
          </span>
        </span>
      </div>
      <ul className="w-full min-w-0 max-w-[26rem] space-y-2.5 @2xl:flex-1 @2xl:space-y-3.5">
        {AUTOMATIONS.map(({ title, schedule, agent, at, pr, made }) => {
          const on = !off.has(title);
          const now = on && at === hour;
          const ended = on && at < hour;
          return (
            <li
              key={title}
              className={cn(
                'flex items-center gap-3 rounded-2xl border px-3.5 backdrop-blur-md transition-[background-color,border-color,box-shadow] duration-500 @2xl:px-4.5',
                now ? 'border-white/50 bg-[#2a4f96]/70 shadow-[0_18px_40px_-12px_rgb(2_6_25/0.9)]' : 'border-white/15 bg-[#0d1838]/60',
              )}
            >
              <button type="button" onClick={() => setHour(at)} className={cn('flex min-w-0 flex-1 cursor-pointer items-center gap-3 py-2 text-left transition-opacity @2xl:gap-3.5 @2xl:py-4', !on && 'opacity-50')}>
                <AgentMark agent={agent} size={18} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium @2xl:text-[15px]">{title}</span>
                  <span key={`${now}-${ended}-${on}`} className="site-fade mt-0.5 flex h-5 items-center gap-1.5 truncate text-xs text-white/65 @2xl:text-[13px]">
                    {!on && 'Paused'}
                    {on && !now && !ended && schedule}
                    {now && <><WorkingSpinner size={13} />Working</>}
                    {ended && <>{pr ? <PrMark pr={pr} className="size-3.5" /> : <ListTodo className="size-3.5 text-[#8fc7ff]" />}<span className="truncate text-white">{made}</span></>}
                  </span>
                </span>
              </button>
              <button
                type="button"
                role="switch"
                aria-checked={on}
                aria-label={title}
                onClick={() => {
                  const next = new Set(off);
                  if (!next.delete(title)) next.add(title);
                  setOff(next);
                }}
                className={cn('flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full px-0.5 transition-colors duration-300', on ? 'bg-sky-500' : 'bg-white/20')}
              >
                <span className={cn('size-4 rounded-full bg-white shadow transition-transform duration-300', on && 'translate-x-4')} />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
