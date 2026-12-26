import { useEffect, useReducer, useRef } from 'react';
import { demoReducer, type DemoAction, type DemoState } from '../live-demo/demo-state';
import { useAutoplay } from './use-autoplay';

const TICK_MS = 1300;

/** A piece of the demo that plays its story over and over, until someone uses it. `null` waits a step. */
export function useStory(start: DemoState, story: (DemoAction | null)[], ms: number) {
  const [state, dispatch] = useReducer(demoReducer, start);
  const step = useRef(0);
  const { show, held } = useAutoplay<HTMLDivElement>(ms, () => {
    const action = step.current < story.length ? story[step.current] : ({ type: 'reset', state: start } as const);
    step.current = (step.current + 1) % (story.length + 1);
    if (action) dispatch(action);
  });
  useEffect(() => {
    if (held) dispatch({ type: 'stop-typing' });
  }, [held]);
  const working = state.sessions.some((s) => s.status === 'working');
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => dispatch({ type: 'tick' }), TICK_MS);
    return () => clearInterval(timer);
  }, [working]);
  return { state, dispatch, show };
}
