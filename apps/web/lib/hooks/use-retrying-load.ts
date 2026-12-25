'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  recordLoadFailure,
  retryDelayMs,
  shouldShowLoadFailure,
  type LoadFailure,
} from '@/lib/load-failure';

type Load = () => Promise<unknown>;

export function useScheduledRetry(failure: LoadFailure | null, retry: () => void): void {
  useEffect(() => {
    const delay = failure && retryDelayMs(failure);
    if (delay === null) return;
    const timer = window.setTimeout(retry, delay);
    window.addEventListener('online', retry);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', retry);
    };
  }, [failure, retry]);
}

/** Runs `load` on mount and whenever its identity changes, so pass a memoized function. */
export function useRetryingLoad(load: Load): { failure: LoadFailure | null; retry: () => Promise<void> } {
  const [failure, setFailure] = useState<LoadFailure | null>(null);
  const running = useRef<{ load: Load; done: Promise<void> } | null>(null);

  const retry = useCallback((): Promise<void> => {
    if (running.current?.load === load) return running.current.done;
    const startedAt = Date.now();
    const isCurrent = () => running.current?.load === load;
    const done = load()
      .then(
        () => {
          if (isCurrent()) setFailure(null);
        },
        (error: unknown) => {
          if (!isCurrent()) return;
          console.error('Failed to load:', error);
          const failedAt = Date.now();
          setFailure((previous) => recordLoadFailure(previous, { error, startedAt, failedAt }));
        },
      )
      .finally(() => {
        if (isCurrent()) running.current = null;
      });
    running.current = { load, done };
    return done;
  }, [load]);

  useEffect(() => void retry(), [retry]);
  useScheduledRetry(failure, retry);

  return { failure: failure && shouldShowLoadFailure(failure) ? failure : null, retry };
}
