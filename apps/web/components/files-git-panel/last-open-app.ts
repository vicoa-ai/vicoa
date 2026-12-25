'use client';

import { useSyncExternalStore } from 'react';
import { getPref, setPref } from '@/lib/desktop-prefs';

const KEY = 'files-last-open-app';
const listeners = new Set<() => void>();

function read(): string | null {
  const stored = getPref<unknown>(KEY);
  return typeof stored === 'string' ? stored : null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function rememberOpenApp(appId: string): void {
  setPref(KEY, appId);
  for (const listener of listeners) listener();
}

/** The id of the app last used from an open file's toolbar, on this device. */
export function useLastOpenApp(): string | null {
  return useSyncExternalStore(subscribe, read, () => null);
}
