import { useEffect, useRef } from 'react';

const SETTLE_MS = 1500;

/** Calls `refresh` once `signal` has changed and then held still for a moment. */
export function useRefreshAfter(signal: string | number, refresh: () => unknown): void {
  const seen = useRef(signal);
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    if (seen.current === signal) return;
    seen.current = signal;
    const timer = setTimeout(() => void latest.current(), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [signal]);
}
