'use client';

import { useState } from 'react';
import Image from 'next/image';
import { ArrowLeft, ArrowRight, Check, ChevronLeft, Maximize, Menu, Monitor, RotateCw, Smartphone } from 'lucide-react';
import { cn } from '@/lib/utils';
import { answerTo, type DemoSession } from './demo-state';
import { PersonAvatar } from './parts';

export const PREVIEW_URL = 'https://habit-rewards.trycloudflare.com';
const HABITS = ['Morning walk', 'Read 10 pages', 'Cook at home'];
const REWARDS = [
  { name: 'Movie night', points: 120, fill: 'bg-[#cdeef1]' },
  { name: 'Breakfast in bed', points: 80, fill: 'bg-[#ffe9c7]' },
  { name: 'A day off dishes', points: 60, fill: 'bg-[#ffd9cf]' },
];
/** Width of the page as a phone and as a desktop browser lays it out, in a view 373px wide. */
const VIEW = 373;
const DESKTOP = 980;

function CouplesPage({ wide, button }: { wide: boolean; button: string }) {
  const [done, setDone] = useState([true, true, false]);
  const points = 220 + done.filter(Boolean).length * 10;
  return (
    <div className={cn('flex min-h-full flex-col bg-[#fdf7ee] text-[#16323a]', wide ? 'px-14' : 'px-6')}>
      <div className="flex h-16 shrink-0 items-center gap-2.5 text-[17px] font-semibold">
        <Image src="/images/demo/habit-rewards.webp" alt="" width={96} height={96} className="size-7 rounded-lg" />
        Habit Rewards
        {wide ? <span className="ml-auto flex gap-8 text-[15px] font-normal"><span>Habits</span><span>Rewards</span><span>Pricing</span></span> : <Menu aria-hidden className="ml-auto size-5" />}
      </div>
      <div className={cn(wide ? 'mt-16 grid grid-cols-2 items-center gap-16' : 'mt-7')}>
        <div>
          <p className={cn('font-semibold text-balance tracking-[-0.045em]', wide ? 'text-[68px]/[1.02]' : 'text-[42px]/[1.04]')}>A habit tracker for two</p>
          <p className={cn('mt-4 text-[#16323a]/75', wide ? 'text-[20px]/relaxed' : 'text-[16px]/relaxed')}>Pick your habits together. The points go into one jar.</p>
          <span className={cn('mt-6 inline-block rounded-full bg-[#13a2b4] px-6 py-3 font-medium text-white', wide ? 'text-[18px]' : 'text-[15px]')}>{button}</span>
        </div>
        <div className={cn('rounded-[26px] bg-white p-3 shadow-[0_24px_50px_-20px_rgb(22_80_90/0.35)]', wide ? 'text-[19px]' : 'mt-8 text-[15px]')}>
          {HABITS.map((habit, i) => (
            <button
              key={habit}
              type="button"
              aria-pressed={done[i]}
              onClick={() => setDone(done.map((was, j) => (j === i ? !was : was)))}
              className="flex w-full cursor-pointer items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition-colors hover:bg-[#13a2b4]/8"
            >
              <span className={cn('flex size-6 items-center justify-center rounded-full border-2 text-white transition-colors', done[i] ? 'border-[#13a2b4] bg-[#13a2b4]' : 'border-[#16323a]/20')}>
                {done[i] && <Check className="site-pop size-3.5" strokeWidth={3} />}
              </span>
              <span className="flex-1">{habit}</span>
              <PersonAvatar person={i === 1 ? 'nick' : 'maya'} className="size-6" />
            </button>
          ))}
          <p className="mt-2 rounded-2xl bg-[#ffe9c7] px-4 py-3 font-medium"><span key={points} className="site-fade tabular-nums">{points}</span> points in the jar</p>
        </div>
      </div>
      {wide && (
        <div className="mt-20 grid grid-cols-3 gap-6 text-[21px]">
          {REWARDS.map(({ name, points: price, fill }) => (
            <p key={name} className={cn('flex h-48 flex-col justify-end rounded-[26px] p-6 font-medium', fill)}>{name}<span className="mt-1 text-[17px] font-normal text-[#16323a]/70">{price} points</span></p>
          ))}
        </div>
      )}
    </div>
  );
}

const TOOL = 'flex size-10 items-center justify-center rounded-xl bg-foreground/[0.07]';

/** The web app an agent is building, open on the phone. Its button says what the agent was told. */
export function PreviewScreen({ session, onBack }: { session: DemoSession; onBack: () => void }) {
  const [wide, setWide] = useState(false);
  const scale = wide ? VIEW / DESKTOP : 1;
  return (
    <>
      <div className="flex h-14 shrink-0 items-center px-4">
        <button type="button" aria-label="Back to the chat" onClick={onBack} className={cn(TOOL, 'cursor-pointer transition-colors hover:bg-foreground/[0.12]')}><ChevronLeft className="size-5" /></button>
        <span className="flex-1 text-center text-[19px]">Live Preview</span>
        <span className={TOOL}><Maximize aria-hidden className="size-4.5" /></span>
      </div>
      <div className="mx-3 mt-1 shrink-0 space-y-2 rounded-2xl border border-border p-2">
        <p className="flex h-10 items-center rounded-xl bg-foreground/[0.07] px-3 text-[14.5px]"><span className="truncate">{PREVIEW_URL}</span></p>
        <div className="flex items-center gap-2">
          <span className="flex rounded-xl border border-border">
            {[{ label: 'Desktop size', Icon: Monitor, value: true }, { label: 'Mobile size', Icon: Smartphone, value: false }].map(({ label, Icon, value }) => (
              <button key={label} type="button" aria-label={label} aria-pressed={wide === value} onClick={() => setWide(value)} className={cn('flex h-9 w-11 cursor-pointer items-center justify-center rounded-xl transition-colors', wide === value ? 'bg-foreground/15' : 'text-muted-foreground hover:text-foreground')}>
                <Icon className="size-[18px]" />
              </button>
            ))}
          </span>
          <span aria-hidden className="ml-auto flex gap-2 [&_svg]:size-[18px]"><span className={TOOL}><ArrowLeft /></span><span className={TOOL}><ArrowRight /></span><span className={TOOL}><RotateCw /></span></span>
        </div>
      </div>
      {/* The page runs on past the edge of a phone that is cut off. */}
      <div className="mx-[8px] mb-[calc(-1*var(--crop,0px))] mt-2 min-h-0 flex-1 overflow-hidden rounded-t-2xl">
        <div key={String(wide)} className="site-fade origin-top-left" style={{ width: VIEW / scale, height: `${100 / scale}%`, transform: `scale(${scale})` }}>
          <CouplesPage wide={wide} button={answerTo(session) ?? 'Start together'} />
        </div>
      </div>
    </>
  );
}
