'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/** A reachable agent answers well inside this. */
export const STOP_ANSWER_TIMEOUT_MS = 5_000;

/** Pressing again while `stopping` doesn't restart the wait for `onUnanswered`. */
export function useStopRequest(
  agentIsWorking: boolean,
  onUnanswered: () => void,
): { stopping: boolean; begin: () => void; cancel: () => void } {
  const [stopping, setStopping] = useState(false);
  const onUnansweredRef = useRef(onUnanswered);
  onUnansweredRef.current = onUnanswered;

  useEffect(() => {
    if (!stopping) return;
    if (!agentIsWorking) {
      setStopping(false);
      return;
    }
    const timer = setTimeout(() => {
      setStopping(false);
      onUnansweredRef.current();
    }, STOP_ANSWER_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [stopping, agentIsWorking]);

  return {
    stopping,
    begin: useCallback(() => setStopping(true), []),
    cancel: useCallback(() => setStopping(false), []),
  };
}
