'use client';

import { useEffect, useMemo, useState } from 'react';
import { cachedList } from '@/lib/client-cache';

/**
 * `loaded`, or until it arrives the copy of list `name` kept from an earlier
 * visit. Each loaded value becomes the next copy.
 */
export function useStoredUntilLoaded<T>(name: string, loaded: T | undefined): T | undefined {
  const list = useMemo(() => cachedList<T>(name), [name]);
  const [stored, setStored] = useState<T | null>(null);
  const isWaiting = loaded === undefined;

  useEffect(() => {
    if (!isWaiting) return;
    let cancelled = false;
    void list.read().then((copy) => {
      if (!cancelled) setStored(copy);
    });
    return () => {
      cancelled = true;
    };
  }, [list, isWaiting]);

  useEffect(() => {
    if (loaded !== undefined) list.save(loaded);
  }, [list, loaded]);

  return loaded ?? stored ?? undefined;
}
