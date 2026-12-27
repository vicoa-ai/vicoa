'use client';

import { useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { Pause, Play } from 'lucide-react';
import posthog from 'posthog-js';
import { Sky } from '@/components/landing/sky';
import { cn } from '@/lib/utils';
import { demoReducer } from './demo-state';
import { DesktopWindow } from './desktop-window';
import { Phone } from './phone';
import { SCENES, sceneState } from './scenes';

const TICK_MS = 1300;
const NOTICE_MS = 5000;
/** How long before a press the pointer sets off. Its glide takes 700ms. */
const AIM_MS = 800;

/** Tailwind's `md`, from which the desktop window shows. */
const ROOMY = '(min-width: 48rem)';
const onRoomyChange = (changed: () => void) => {
  const query = window.matchMedia(ROOMY);
  query.addEventListener('change', changed);
  return () => query.removeEventListener('change', changed);
};

type Aim = { to: string; pressed: boolean };

function Pointer({ aim, stage }: { aim: Aim | null; stage: RefObject<HTMLDivElement | null> }) {
  const ref = useRef<HTMLDivElement>(null);
  const to = aim?.to;
  useLayoutEffect(() => {
    const pointer = ref.current;
    const box = stage.current?.getBoundingClientRect();
    const target = to && stage.current?.querySelector(`[data-tour="${CSS.escape(to)}"]`)?.getBoundingClientRect();
    if (!pointer || !box) return;
    const seen = target && target.width > 0;
    pointer.style.opacity = seen ? '1' : '0';
    if (!seen) return;
    pointer.style.translate = `${target.left - box.left + Math.min(target.width / 2, 60)}px ${target.top - box.top + target.height / 2}px`;
  }, [to, stage]);
  return (
    <div
      ref={ref}
      aria-hidden
      className="pointer-events-none absolute left-0 top-0 z-40 opacity-0 transition-[translate,opacity] duration-700 ease-[cubic-bezier(0.5,0,0.15,1)]"
    >
      {aim?.pressed && <span key={to} className="site-press absolute -left-4 -top-4 size-8 rounded-full bg-sky-400/50" />}
      <svg viewBox="0 0 20 22" className={cn('relative w-5 drop-shadow-[0_2px_3px_rgb(0_0_0/0.45)] transition-[scale] duration-150', aim?.pressed && 'scale-90')}>
        <path d="M2 1.5v16.2l4.3-4 2.7 6.2 3-1.3-2.7-6.1h6z" fill="#fff" stroke="#111" strokeWidth="1.3" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

/** `children` is the headline, which shares the sky with the demo. */
export function LiveDemo({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(demoReducer, sceneState(SCENES[0]));
  // `run` counts up each time a scene is shown, so the same one can play again.
  const [shown, setShown] = useState({ index: 0, run: 0 });
  const [touring, setTouring] = useState(false);
  const [visible, setVisible] = useState(false);
  const [phoneFirst, setPhoneFirst] = useState(false);
  const [aim, setAim] = useState<Aim | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const reported = useRef(false);
  // `true` on the server: the window is in the served page, so a computer paints it at once.
  const roomy = useSyncExternalStore(onRoomyChange, () => window.matchMedia(ROOMY).matches, () => true);
  const scene = SCENES[shown.index];
  const playing = touring && visible;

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
  }, [visible, shown]);

  useEffect(() => {
    // On a lock screen it stays until it is read.
    if (!state.notice || state.phone === 'lock') return;
    const timer = setTimeout(() => dispatch({ type: 'dismiss-notice' }), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [state.notice, state.phone]);

  // Not scrollIntoView, which would scroll the page as well.
  useEffect(() => {
    const bar = tabsRef.current;
    const tab = bar?.children[shown.index];
    if (bar && tab instanceof HTMLElement) bar.scrollTo({ left: tab.offsetLeft - bar.clientWidth / 2 + tab.offsetWidth / 2, behavior: 'smooth' });
  }, [shown.index]);

  const show = (index: number) => {
    dispatch({ type: 'reset', state: sceneState(SCENES[index]) });
    setPhoneFirst(SCENES[index].phoneFirst ?? false);
    setAim(null);
    setShown(({ run }) => ({ index, run: run + 1 }));
  };

  useEffect(() => {
    if (!playing) return;
    const timers = scene.steps.flatMap(({ at, to, action }) => [
      ...(to ? [setTimeout(() => setAim({ to, pressed: false }), at - AIM_MS)] : []),
      setTimeout(() => {
        setAim(to ? { to, pressed: true } : null);
        dispatch(action);
      }, at),
    ]);
    timers.push(setTimeout(() => show((shown.index + 1) % SCENES.length), scene.ms));
    return () => {
      timers.forEach(clearTimeout);
      setAim(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a scene is picked by `shown`
  }, [playing, shown]);

  const takeOver = () => {
    setTouring(false);
    dispatch({ type: 'stop-typing' });
    if (reported.current) return;
    reported.current = true;
    posthog.capture('landing_demo_used', { scene: scene.id });
  };

  return (
    <div data-sky className="relative -mt-16 overflow-hidden pt-16">
      <div className="absolute inset-x-0 top-0 bottom-24 md:bottom-40">
        <Sky hour={state.hour ?? scene.hour} rise={0.3} />
        <div className="absolute inset-x-0 top-0 h-[36rem] bg-linear-to-b from-[#030a26]/55 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 h-72 bg-linear-to-t from-background to-transparent" />
      </div>

      <div className="relative">{children}</div>

      <div className="relative flex items-center justify-center gap-1.5 px-3 pb-5">
        <div ref={tabsRef} className="site-bare flex max-w-full items-center gap-0.5 overflow-x-auto rounded-full bg-black/30 p-1 text-[13px] text-white backdrop-blur-xl">
          {SCENES.map((s, i) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={i === shown.index}
              onClick={() => {
                setTouring(true);
                show(i);
                posthog.capture('landing_demo_scene_selected', { scene: s.id });
              }}
              className={cn(
                'relative shrink-0 cursor-pointer overflow-hidden rounded-full px-3.5 py-1.5 transition-colors duration-300',
                i === shown.index ? 'bg-white/20' : 'text-white/75 hover:text-white',
              )}
            >
              {i === shown.index && playing && (
                <span key={shown.run} aria-hidden className="site-fill absolute inset-0 origin-left bg-white/15" style={{ animationDuration: `${scene.ms}ms` }} />
              )}
              <span className="relative">{s.tab}</span>
            </button>
          ))}
          <button
            type="button"
            aria-label={touring ? 'Pause the tour' : 'Play the tour'}
            onClick={() => {
              if (!touring) show(shown.index);
              setTouring(!touring);
            }}
            className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-white/75 transition-colors hover:bg-white/15 hover:text-white"
          >
            {touring ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
          </button>
        </div>
      </div>

      <div
        ref={stageRef}
        data-phone-first={phoneFirst || undefined}
        onPointerDownCapture={takeOver}
        onKeyDownCapture={takeOver}
        className="relative mx-auto max-w-[1440px] px-3 lg:px-8"
      >
        {roomy && (
          <DesktopWindow
            key={shown.run}
            state={state}
            dispatch={dispatch}
            className="hidden h-[clamp(570px,calc(100svh-250px),690px)] w-full md:block xl:w-[calc(100%-240px)]"
          />
        )}
        <Phone
          run={shown.run}
          state={state}
          dispatch={dispatch}
          className={cn(
            'mx-auto origin-bottom-right transition-[translate,scale,opacity] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] [--fit:0.74] md:absolute md:bottom-0 md:right-8 md:[--fit:0.62]',
            phoneFirst ? 'xl:scale-[1.12]' : 'md:max-xl:pointer-events-none md:max-xl:translate-y-10 md:max-xl:opacity-0',
          )}
        />
        <Pointer aim={aim} stage={stageRef} />
      </div>

      <p key={scene.id} className="site-fade relative mx-auto flex min-h-24 max-w-4xl items-center justify-center px-6 pt-4 text-center text-sm text-balance text-muted-foreground sm:text-base">
        {scene.caption}
      </p>
    </div>
  );
}
