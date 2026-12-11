'use client';

import { useCallback, useEffect, useState } from 'react';

import { getPref, setPref } from './desktop-prefs';
import type { UsagePercentMode } from './global-usage';

/**
 * This device's choices for the plan-usage views, stored like the sidebar
 * rows (`lib/sidebar-nav-pref.ts`): desktop settings, else localStorage.
 */

const SIDEBAR_WINDOWS_KEY = 'usage-sidebar-windows';
const PERCENT_MODE_KEY = 'usage-percent-mode';
const CHANGE_EVENT = 'vicoa:usage-pref';

function readSidebarWindows(): string[] | null {
  const stored = getPref<unknown>(SIDEBAR_WINDOWS_KEY);
  return Array.isArray(stored) ? stored.filter((k): k is string => typeof k === 'string') : null;
}

function readPercentMode(): UsagePercentMode {
  return getPref<unknown>(PERCENT_MODE_KEY) === 'left' ? 'left' : 'used';
}

export interface UsagePrefs {
  /** The windows ticked for the sidebar, or null for the default (each provider's tightest). */
  sidebarWindows: string[] | null;
  saveSidebarWindows: (next: string[]) => void;
  percentMode: UsagePercentMode;
  setPercentMode: (next: UsagePercentMode) => void;
}

export function useUsagePrefs(): UsagePrefs {
  const [sidebarWindows, setSidebarWindows] = useState<string[] | null>(null);
  const [percentMode, setPercentModeState] = useState<UsagePercentMode>('used');

  useEffect(() => {
    const read = () => {
      setSidebarWindows(readSidebarWindows());
      setPercentModeState(readPercentMode());
    };
    read();
    window.addEventListener(CHANGE_EVENT, read);
    return () => window.removeEventListener(CHANGE_EVENT, read);
  }, []);

  const saveSidebarWindows = useCallback((next: string[]) => {
    setPref(SIDEBAR_WINDOWS_KEY, next);
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }, []);
  const setPercentMode = useCallback((next: UsagePercentMode) => {
    setPref(PERCENT_MODE_KEY, next);
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }, []);

  return { sidebarWindows, saveSidebarWindows, percentMode, setPercentMode };
}
