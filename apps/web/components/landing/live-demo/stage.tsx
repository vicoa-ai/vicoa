'use client';

import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Pause, Play } from 'lucide-react';
import posthog from 'posthog-js';
import { Sky } from '@/components/landing/sky';
import { cn } from '@/lib/utils';
import { useOnUse } from '../use-on-use';
import { demoReducer } from './demo-state';
import { DesktopWindow } from './desktop-window';
import { Phone } from './phone';
import { PHONE_SCENES } from './phone-scenes';
import { SCENES, sceneState } from './scenes';

const TICK_MS = 1300;
const PHONE_TICK_MS = 1000;
const NOTICE_MS = 5000;
/** How long before a press the pointer sets off. Its glide takes 700ms. */
const AIM_MS = 800;

/** How long a finger shows before and after its tap. */
const FINGER_MS = 400;

/** Below Tailwind's `md`. */
const SMALL = '(width < 48rem)';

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

function Finger({ to, pressed }: Aim) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const finger = ref.current;
    const stage = finger?.offsetParent;
    const target = stage?.querySelector(`[data-phone] [data-tour="${CSS.escape(to)}"]`)?.getBoundingClientRect();
    if (!finger || !stage || !target) return;
    const box = stage.getBoundingClientRect();
    finger.style.left = `${target.left - box.left + target.width / 2}px`;
    finger.style.top = `${target.top - box.top + target.height / 2}px`;
    finger.style.visibility = 'visible';
  }, [to]);
  return (
    <span ref={ref} aria-hidden className="pointer-events-none invisible absolute z-40">
      {pressed && <span className="site-press absolute -left-7 -top-7 size-14 rounded-full bg-sky-400/50" />}
      <span className={cn('site-pop absolute -left-4 -top-4 size-8 rounded-full border-2 border-white/90 bg-white/40 shadow-[0_2px_10px_rgb(0_0_0/0.45)] transition-[scale] duration-150', pressed && 'scale-75')} />
    </span>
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
  const devicesRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const reported = useRef(false);
  const [small, setSmall] = useState(false);
  const scenes = small ? PHONE_SCENES : SCENES;
  const scene = scenes[shown.index];
  const playing = touring && visible;
  const byFinger = (to: string) => small || to.startsWith('phone:');

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    setSmall(window.matchMedia(SMALL).matches);
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) setTouring(true);
    const sight = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold: 0.15 });
    sight.observe(stage);
    return () => sight.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    const timer = setInterval(() => dispatch({ type: 'tick' }), small ? PHONE_TICK_MS : TICK_MS);
    return () => clearInterval(timer);
  }, [visible, shown, small]);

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
    dispatch({ type: 'reset', state: sceneState(scenes[index]) });
    setPhoneFirst(scenes[index].phoneFirst ?? false);
    setAim(null);
    setShown(({ run }) => ({ index, run: run + 1 }));
  };

  useEffect(() => {
    if (!playing) return;
    const timers = scene.steps.flatMap(({ at, to, action }) => [
      ...(to ? [setTimeout(() => setAim({ to, pressed: false }), at - (byFinger(to) ? FINGER_MS : AIM_MS))] : []),
      ...(to && byFinger(to) ? [setTimeout(() => setAim(null), at + FINGER_MS)] : []),
      setTimeout(() => {
        setAim(to ? { to, pressed: true } : null);
        dispatch(action);
      }, at),
    ]);
    timers.push(setTimeout(() => show((shown.index + 1) % scenes.length), scene.ms));
    return () => {
      timers.forEach(clearTimeout);
      setAim(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shown` and `small` pick the scene
  }, [playing, shown, small]);

  const takeOver = () => {
    setTouring(false);
    dispatch({ type: 'stop-typing' });
    if (reported.current) return;
    reported.current = true;
    posthog.capture('landing_demo_used', { scene: scene.id });
  };
  const onUse = useOnUse(takeOver);

  return (
    <div data-sky className="relative -mt-16 overflow-hidden pt-16">
      <div className="absolute inset-x-0 top-0 bottom-24 md:bottom-40">
        <Sky hour={state.hour ?? scene.hour} rise={0.3} />
        <div className="absolute inset-x-0 top-0 h-[36rem] bg-linear-to-b from-[#030a26]/55 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 h-72 bg-linear-to-t from-background to-transparent" />
      </div>

      <div className="relative">{children}</div>

      <div ref={stageRef} className="relative max-md:pt-[calc((100vw-1.5rem)*0.572+1.75rem)]">
        <div className="relative flex items-center justify-center gap-1.5 px-3 pb-5">
          <div ref={tabsRef} className="site-bare flex max-w-full items-center gap-0.5 overflow-x-auto rounded-full bg-black/30 p-1 text-[13px] text-white backdrop-blur-xl max-md:bg-black/50">
            {scenes.map((s, i) => (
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
          ref={devicesRef}
          data-phone-first={phoneFirst || undefined}
          {...onUse}
          className="mx-auto max-w-[1440px] px-3 md:relative lg:px-8"
        >
          <DesktopWindow
            key={shown.run}
            inert={small}
            state={state}
            dispatch={dispatch}
            className="max-md:absolute max-md:inset-x-3 max-md:top-0 max-md:aspect-[1000/572] md:h-[clamp(570px,calc(100svh-250px),690px)] md:w-full xl:w-[calc(100%-240px)]"
          />
          <Phone
            run={shown.run}
            state={state}
            dispatch={dispatch}
            className={cn(
              'mx-auto origin-bottom-right transition-[translate,scale,opacity] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] [--fit:0.68] md:absolute md:bottom-0 md:right-8 md:[--fit:0.62]',
              phoneFirst ? 'xl:scale-[1.12]' : 'md:max-xl:pointer-events-none md:max-xl:translate-y-10 md:max-xl:opacity-0',
            )}
          />
          <Pointer aim={aim && !byFinger(aim.to) ? aim : null} stage={devicesRef} />
          {aim && byFinger(aim.to) && <Finger key={aim.to} {...aim} />}
        </div>
      </div>

      <p key={scene.id} className="site-fade relative mx-auto flex min-h-24 max-w-4xl items-center justify-center px-6 pt-4 text-center text-sm text-balance text-muted-foreground sm:text-base">
        {scene.caption}
      </p>
    </div>
  );
}
