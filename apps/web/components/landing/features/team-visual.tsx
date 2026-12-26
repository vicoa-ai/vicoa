'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, ThumbsUp } from 'lucide-react';
import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import { cn } from '@/lib/utils';
import { nameOf, type AgentId, type Principal, type TaskStatus } from '../live-demo/demo-state';
import { AgentMark, Faces, PriorityBars, PrincipalMark, taskStatus, TaskStatusIcon } from '../live-demo/parts';
import { useAutoplay } from './use-autoplay';

const ASK = 'can you review it?';
/** Where the thread waits for Nick, and where it ends. */
const NICKS_TURN = 1;
const LAST = 4;
/** How long each step stays, in ms. */
const WAIT = [2000, 2800, 1200, 2000];

const statusAt = (step: number): TaskStatus => (step === 0 ? 'in_progress' : 'in_review');

function Mention({ who }: { who: AgentId }) {
  return <span className="rounded bg-sky-500/15 px-1 py-px text-sky-700 dark:text-sky-300">@{nameOf(who)}</span>;
}

function Said({ by, children }: { by: Principal; children: ReactNode }) {
  return (
    <div className="site-rise flex gap-3">
      <PrincipalMark who={by} className="mt-0.5 size-7" />
      <div className="min-w-0 flex-1 leading-relaxed">
        <p className="font-medium">{nameOf(by)}</p>
        <div className="text-foreground/85">{children}</div>
      </div>
    </div>
  );
}

const Working = ({ who }: { who: AgentId }) => (
  <p className="site-rise flex items-center gap-3 text-muted-foreground">
    <span className="flex w-7 justify-center"><AgentMark agent={who} size={16} /></span>
    {nameOf(who)} is working
    <WorkingSpinner size={14} />
  </p>
);

/** People and agents in the comments of one task. */
export function TeamVisual() {
  const [step, setStep] = useState(0);
  const [liked, setLiked] = useState(false);
  const thread = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  const { show, held } = useAutoplay<HTMLDivElement>(600, () => setSeen(true));
  // Once someone has taken over, only Nick's comment waits for them.
  const waits = !(seen || held) || step === LAST || (held && step === NICKS_TURN);
  useEffect(() => {
    if (waits) return;
    const timer = setTimeout(() => setStep(step + 1), WAIT[step]);
    return () => clearTimeout(timer);
  }, [waits, step]);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) setStep(NICKS_TURN);
  }, []);
  useEffect(() => {
    thread.current?.scrollTo({ top: thread.current.scrollHeight, behavior: 'smooth' });
  }, [step]);
  const status = statusAt(step);
  const asking = step === NICKS_TURN;
  return (
    <div {...show} className="absolute inset-0 flex items-center justify-center px-5 sm:px-10">
      <div className="site-app flex h-[82%] w-full max-w-[33rem] flex-col overflow-hidden rounded-3xl bg-card text-[13px] text-foreground shadow-[0_40px_80px_-28px_rgb(5_15_45/0.75)] sm:text-[15px]">
        <header className="shrink-0 border-b border-border px-5 pb-4 pt-5 sm:px-6">
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <PriorityBars level={4} />
            HAB-21
            <span key={status} className="site-fade ml-auto flex items-center gap-1.5 text-foreground"><TaskStatusIcon status={status} />{taskStatus(status).label}</span>
          </p>
          <p className="mt-2 text-base font-medium sm:text-lg">Reward shop shows the wrong price</p>
        </header>
        <div ref={thread} className="site-bare min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5 sm:px-6">
          <Said by="maya"><Mention who="claude" /> the shop shows the full price during a sale.</Said>
          {step === 0 && <Working who="claude" />}
          {step >= 1 && (
            <Said by="claude">
              Fixed. It shows the sale price now, with the old one crossed out.
              <button
                type="button"
                aria-label="Like"
                aria-pressed={liked}
                onClick={() => setLiked(!liked)}
                className={cn(
                  'mt-2.5 flex h-7 cursor-pointer items-center gap-2 rounded-full border px-2.5 text-xs transition-colors',
                  liked ? 'border-sky-500/50 bg-sky-500/10' : 'border-border text-muted-foreground hover:border-foreground/30',
                )}
              >
                <ThumbsUp className={cn('size-3.5', liked && 'site-pop')} />
                <Faces people={liked ? ['maya', 'nick'] : ['maya']} />
              </button>
            </Said>
          )}
          {step >= 2 && <Said by="nick"><Mention who="codex" /> {ASK}</Said>}
          {step === 3 && <Working who="codex" />}
          {step >= 4 && <Said by="codex">Looks right. I added a test for the last day of a sale.</Said>}
        </div>
        <button
          type="button"
          disabled={!asking}
          onClick={() => setStep(NICKS_TURN + 1)}
          className="group mx-4 mb-4 flex h-12 shrink-0 items-center gap-1.5 rounded-2xl border border-border bg-background pl-4 pr-2 text-left enabled:cursor-pointer sm:mx-5 sm:mb-5"
        >
          {asking ? <span key="ask" className="site-fade min-w-0 flex-1 truncate"><Mention who="codex" /> {ASK}</span> : <span className="min-w-0 flex-1 truncate text-muted-foreground">Leave a comment</span>}
          <span className={cn('flex size-8 items-center justify-center rounded-full transition-colors duration-300', asking ? 'bg-foreground text-background group-hover:bg-foreground/85' : 'bg-foreground/10 text-muted-foreground')}>
            <ArrowUp className="size-4" />
          </span>
        </button>
      </div>
    </div>
  );
}
