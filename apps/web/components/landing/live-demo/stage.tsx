'use client';

import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { Pause, Play } from 'lucide-react';
import posthog from 'posthog-js';
import { Sky, type SkyHourId } from '@/components/landing/sky';
import { cn } from '@/lib/utils';
import { INITIAL_STATE } from './demo-content';
import { demoReducer, type DemoAction } from './demo-state';
import { DesktopWindow } from './desktop-window';
import { KEY_MS } from './parts';
import { Phone } from './phone';

type Scene = {
  id: string;
  tab: string;
  hour: SkyHourId;
  caption: string;
  open: Extract<DemoAction, { type: 'set-scene' }>['state'];
  /** Brings the phone to the front. */
  phoneFirst?: boolean;
  /** How long the tour stays, and what it does by itself in that time. */
  ms: number;
  steps?: { after: number; action: DemoAction }[];
};

const TICK_MS = 1300;
const NOTICE_MS = 5000;
/** Just after the session's first job is done. */
const TYPE_AT = 5200;
const FOLLOW_UP_KEYS = INITIAL_STATE.sessions.find((s) => s.id === 'cart')?.followUp?.prompt.length ?? 0;

const SCENES: Scene[] = [
  {
    id: 'parallel',
    tab: 'Run in parallel',
    hour: 'dawn',
    caption: 'Claude Code, Codex, OpenCode and more side by side, each on its own git worktree.',
    open: { view: 'chat', panel: 'changes', phone: 'sessions', activeId: 'cart' },
    ms: 15000,
    steps: [
      { after: TYPE_AT, action: { type: 'type-follow-up', id: 'cart' } },
      { after: TYPE_AT + FOLLOW_UP_KEYS * KEY_MS + 500, action: { type: 'send-follow-up', id: 'cart' } },
    ],
  },
  {
    id: 'review',
    tab: 'Review changes',
    hour: 'noon',
    caption: 'Read every diff, open any file, and use a real terminal, right beside the chat.',
    open: { view: 'chat', panel: 'changes', phone: 'changes', activeId: 'passkeys' },
    ms: 8000,
  },
  {
    id: 'tasks',
    tab: 'Plan on a board',
    hour: 'afternoon',
    caption: 'Keep the backlog next to the agents. Start a session from any task.',
    open: { view: 'tasks', phone: 'tasks', notice: null },
    ms: 9000,
    steps: [{ after: 3200, action: { type: 'start-task', id: 'SHOP-31', agent: 'claude' } }],
  },
  {
    id: 'steer',
    tab: 'Steer from your phone',
    hour: 'dusk',
    caption: 'Get a push when an agent needs you. Answer on the phone and the desktop carries on.',
    open: { view: 'chat', panel: null, phone: 'chat', activeId: 'passkeys', notice: null },
    phoneFirst: true,
    ms: 12000,
    steps: [{ after: 4200, action: { type: 'answer', id: 'passkeys', option: 0 } }],
  },
  {
    id: 'schedule',
    tab: 'Run on a schedule',
    hour: 'night',
    caption: 'Hand off the routine work. It runs while you sleep and is ready to read in the morning.',
    open: { view: 'automations', phone: 'automations', notice: null },
    ms: 9000,
    steps: [{ after: 3200, action: { type: 'run-automation', id: 'deps' } }],
  },
];

/** `children` is the headline, which shares the sky with the demo. */
export function LiveDemo({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(demoReducer, INITIAL_STATE);
  const [index, setIndex] = useState(0);
  // The tour moves on by itself until someone uses the demo, or pauses it.
  const [touring, setTouring] = useState(false);
  const [visible, setVisible] = useState(false);
  const [phoneFirst, setPhoneFirst] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const reported = useRef(false);
  const scene = SCENES[index];

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) setTouring(true);
    const sight = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold: 0.25 });
    sight.observe(stage);
    return () => sight.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    const timer = setInterval(() => dispatch({ type: 'tick' }), TICK_MS);
    return () => clearInterval(timer);
  }, [visible]);

  useEffect(() => {
    if (!state.notice) return;
    const timer = setTimeout(() => dispatch({ type: 'dismiss-notice' }), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [state.notice]);

  const show = (next: number) => {
    // Round again from the start, or the board and the lists would only grow.
    if (next === 0 && touring) dispatch({ type: 'reset', state: INITIAL_STATE });
    dispatch({ type: 'set-scene', state: SCENES[next].open });
    setPhoneFirst(SCENES[next].phoneFirst ?? false);
    setIndex(next);
  };

  useEffect(() => {
    if (!touring || !visible) return;
    const { ms, steps = [] } = SCENES[index];
    const timers = steps.map(({ after, action }) => setTimeout(() => dispatch(action), after));
    timers.push(setTimeout(() => show((index + 1) % SCENES.length), ms));
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `show` only reads what is listed
  }, [touring, visible, index]);

  useEffect(() => {
    if (!touring) dispatch({ type: 'stop-typing' });
  }, [touring]);

  const takeOver = () => {
    setTouring(false);
    if (reported.current) return;
    reported.current = true;
    posthog.capture('landing_demo_used', { scene: scene.id });
  };

  return (
    <div ref={stageRef} className="relative overflow-hidden rounded-[1.75rem] ring-1 ring-black/5 dark:ring-white/10">
      <Sky hour={scene.hour} rise={0.34} />
      <div aria-hidden className="absolute inset-x-0 top-0 h-[36rem] bg-linear-to-b from-[#030a26]/50 to-transparent" />

      <div className="relative">{children}</div>

      <div
        onPointerDownCapture={takeOver}
        onKeyDownCapture={takeOver}
        className="relative mx-auto h-[570px] max-w-[1360px] px-3 md:h-[670px] lg:px-8"
      >
        <DesktopWindow
          state={state}
          dispatch={dispatch}
          onPhone={() => setPhoneFirst(true)}
          className="hidden h-[650px] w-full md:flex xl:w-[calc(100%-170px)]"
        />
        <Phone
          state={state}
          dispatch={dispatch}
          className={cn(
            'mx-auto h-[560px] w-[270px] transition-[translate,scale,opacity] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)]',
            'md:absolute md:bottom-0 md:right-10 md:h-[540px] md:w-[262px] md:origin-bottom-right xl:right-8',
            phoneFirst ? 'md:-translate-y-3 xl:scale-[1.06]' : 'md:max-xl:pointer-events-none md:max-xl:translate-y-10 md:max-xl:opacity-0',
          )}
        />
      </div>

      <div className="relative flex justify-center px-3 pt-6 sm:pt-8">
        <div className="site-tabs flex max-w-full items-center gap-0.5 overflow-x-auto rounded-full bg-black/35 p-1 text-[13px] text-white backdrop-blur-xl">
          {SCENES.map((s, i) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={i === index}
              onClick={(e) => {
                setTouring(false);
                show(i);
                // Not scrollIntoView, which would scroll the page as well.
                const bar = e.currentTarget.parentElement;
                bar?.scrollTo({ left: e.currentTarget.offsetLeft - bar.clientWidth / 2 + e.currentTarget.offsetWidth / 2, behavior: 'smooth' });
                posthog.capture('landing_demo_scene_selected', { scene: s.id });
              }}
              className={cn(
                'relative shrink-0 cursor-pointer overflow-hidden rounded-full px-3.5 py-1.5 transition-colors duration-300',
                i === index ? 'bg-white/20' : 'text-white/75 hover:text-white',
              )}
            >
              {i === index && touring && visible && (
                <span key={index} aria-hidden className="site-fill absolute inset-0 origin-left bg-white/15" style={{ animationDuration: `${scene.ms}ms` }} />
              )}
              <span className="relative">{s.tab}</span>
            </button>
          ))}
          <button
            type="button"
            aria-label={touring ? 'Pause the tour' : 'Play the tour'}
            onClick={() => setTouring(!touring)}
            className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-white/75 transition-colors hover:bg-white/15 hover:text-white"
          >
            {touring ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
          </button>
        </div>
      </div>

      <p key={scene.id} className="site-fade relative mx-auto min-h-[5.5rem] max-w-3xl px-6 pb-8 pt-4 text-center text-sm text-balance text-white/90 sm:text-base">
        {scene.caption}
      </p>
    </div>
  );
}
