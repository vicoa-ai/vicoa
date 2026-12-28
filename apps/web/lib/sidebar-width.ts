'use client';

import { useCallback, useEffect, useState } from 'react';

/** The app sidebar's width on this device, which the user sets by dragging its edge. */
export interface SidebarSize {
  storageKey: string;
  defaultWidth: number;
  bounds: { min: number; max: number };
}

export const WEB_SIDEBAR: SidebarSize = {
  storageKey: 'sidebar-width',
  defaultWidth: 256,
  bounds: { min: 180, max: 600 },
};

export const DESKTOP_SIDEBAR: SidebarSize = {
  storageKey: 'desktop-sidebar-width',
  defaultWidth: 256,
  bounds: { min: 200, max: 480 },
};

const CHANGE_EVENT = 'vicoa:sidebar-width';

export function parseSidebarWidth(saved: string | null, { defaultWidth, bounds }: SidebarSize): number {
  const width = saved ? parseInt(saved, 10) : NaN;
  return Number.isFinite(width) ? Math.min(bounds.max, Math.max(bounds.min, width)) : defaultWidth;
}

/** The default on the first render, so SSR agrees with the first client paint. */
export function useSidebarWidth(sidebar: SidebarSize): [number, (width: number) => void] {
  const [width, setWidth] = useState(sidebar.defaultWidth);

  useEffect(() => {
    const read = () => setWidth(parseSidebarWidth(window.localStorage.getItem(sidebar.storageKey), sidebar));
    read();
    window.addEventListener(CHANGE_EVENT, read);
    return () => window.removeEventListener(CHANGE_EVENT, read);
  }, [sidebar]);

  const saveWidth = useCallback(
    (next: number) => {
      setWidth(next);
      window.localStorage.setItem(sidebar.storageKey, String(next));
      window.dispatchEvent(new Event(CHANGE_EVENT));
    },
    [sidebar],
  );

  return [width, saveWidth];
}
