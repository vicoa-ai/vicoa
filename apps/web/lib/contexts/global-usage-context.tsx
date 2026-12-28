'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import {
  groupUsage,
  usageTargetKey,
  usageTargets,
  type ProviderUsageGroup,
  type UsageReading,
  type UsageTarget,
} from '@/lib/global-usage';
import { useNow } from '@/lib/hooks/use-session-liveness';
import { fetchProviderUsage } from '@/lib/provider-usage';
import { useMachines } from '@/lib/use-machines';

const POLL_MS = 5 * 60_000;
const REFOCUS_MS = 2 * 60_000;
const OPEN_MS = 30_000;
const TICK_MS = 60_000;

export interface GlobalUsage {
  /** One group per provider that reported windows, in display order. */
  groups: ProviderUsageGroup[];
  /** An online machine has not answered for the first time yet, so `groups` may still grow. */
  waiting: boolean;
  /** A fetch of every target is in flight. */
  fetching: boolean;
  /** Ask again unless the last full fetch is under 30 s old. */
  refresh: () => void;
}

/**
 * Plan usage for every provider on every online machine. The daemons do the
 * fetching (`fetch-provider-usage`, which caches each answer for 30 s); this
 * hook decides when to ask:
 *
 *  - a target it has not asked yet (first load, a machine came online, an
 *    agent was installed) right away;
 *  - every target every 5 minutes while the window is visible, and on coming
 *    back to the window once 2 minutes have passed;
 *  - on `refresh()` (the popover opening) once 30 seconds have passed.
 *
 * A fetch that comes back empty (machine unreachable, the provider's API
 * refused) keeps the last good reading: a reading a few minutes old is more
 * use than a row that blinks out.
 */
function useGlobalUsageSource(enabled: boolean): GlobalUsage {
  const { machines } = useMachines(enabled);
  // No frame says a machine went offline: its heartbeat just ages out, so the
  // targets are re-read on a clock, which drops a machine that stopped
  // answering (and its readings) within a tick of it counting as offline.
  const now = useNow();
  const targets = useMemo(() => (enabled ? usageTargets(machines, now) : []), [enabled, machines, now]);
  const targetsKey = targets.map(usageTargetKey).join(',');
  const targetsRef = useRef<UsageTarget[]>(targets);
  targetsRef.current = targets;

  const [readings, setReadings] = useState<Record<string, UsageReading>>({});
  const [fetching, setFetching] = useState(false);
  const lastFullFetchRef = useRef(0);
  const fullFetchInFlightRef = useRef(false);
  const askedRef = useRef<Set<string>>(new Set());

  const fetchTargets = useCallback(async (list: readonly UsageTarget[]) => {
    await Promise.all(
      list.map(async (target) => {
        const report = await fetchProviderUsage(target.machineId, target.provider);
        const key = usageTargetKey(target);
        setReadings((prev) => {
          if (!report && prev[key]) return prev;
          return {
            ...prev,
            [key]: { ...target, windows: report?.windows ?? null, account: report?.account ?? null },
          };
        });
      }),
    );
  }, []);

  const refreshAll = useCallback(
    (minAgeMs: number) => {
      if (fullFetchInFlightRef.current) return;
      if (Date.now() - lastFullFetchRef.current < minAgeMs) return;
      const list = targetsRef.current;
      if (list.length === 0) return;
      lastFullFetchRef.current = Date.now();
      fullFetchInFlightRef.current = true;
      setFetching(true);
      void fetchTargets(list).finally(() => {
        fullFetchInFlightRef.current = false;
        setFetching(false);
      });
    },
    [fetchTargets],
  );

  // Targets not asked yet. A target that drops out (its machine went offline)
  // is forgotten, so it is asked again the moment it comes back.
  useEffect(() => {
    const current = new Set(targetsRef.current.map(usageTargetKey));
    for (const key of askedRef.current) {
      if (!current.has(key)) askedRef.current.delete(key);
    }
    const fresh = targetsRef.current.filter((t) => !askedRef.current.has(usageTargetKey(t)));
    if (fresh.length === 0) return;
    for (const t of fresh) askedRef.current.add(usageTargetKey(t));
    if (lastFullFetchRef.current === 0) lastFullFetchRef.current = Date.now();
    void fetchTargets(fresh);
  }, [targetsKey, fetchTargets]);

  useEffect(() => {
    if (!enabled) return;
    const visible = () => document.visibilityState === 'visible';
    const id = window.setInterval(() => {
      if (visible()) refreshAll(POLL_MS);
    }, TICK_MS);
    const onReturn = () => {
      if (visible()) refreshAll(REFOCUS_MS);
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [enabled, refreshAll]);

  const groups = useMemo(
    () =>
      groupUsage(
        targets.flatMap((t) => {
          const reading = readings[usageTargetKey(t)];
          // The current name, in case the machine was renamed since its fetch.
          return reading ? [{ ...reading, machineName: t.machineName }] : [];
        }),
      ),
    [targets, readings],
  );

  const waiting = targets.some((t) => !readings[usageTargetKey(t)]);

  const refresh = useCallback(() => refreshAll(OPEN_MS), [refreshAll]);

  return { groups, waiting, fetching, refresh };
}

interface GlobalUsageContextValue {
  usage: GlobalUsage;
  /** Count one more reader on screen; the returned function takes it back. */
  addReader: () => () => void;
}

const GlobalUsageContext = createContext<GlobalUsageContextValue | null>(null);

/**
 * One plan-usage fetcher for the whole dashboard, so every view shows the
 * same numbers and each machine is asked once. It asks only while a reader is
 * active.
 */
export function GlobalUsageProvider({ children }: { children: ReactNode }) {
  const [readers, setReaders] = useState(0);
  const usage = useGlobalUsageSource(readers > 0);
  const addReader = useCallback(() => {
    setReaders((n) => n + 1);
    return () => setReaders((n) => n - 1);
  }, []);
  const value = useMemo(() => ({ usage, addReader }), [usage, addReader]);
  return <GlobalUsageContext.Provider value={value}>{children}</GlobalUsageContext.Provider>;
}

/** `active` false reads the shared usage without keeping the fetcher running. */
export function useGlobalUsage(active: boolean): GlobalUsage {
  const context = useContext(GlobalUsageContext);
  if (!context) throw new Error('useGlobalUsage must be used inside GlobalUsageProvider');
  const { addReader } = context;
  useEffect(() => (active ? addReader() : undefined), [active, addReader]);
  return context.usage;
}
