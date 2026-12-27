'use client';

import { useCallback, useSyncExternalStore } from 'react';

/** Whether the window matches `query`, following resizes. Null on the server
 *  and until the page is live: leave what the first paint shows to CSS. */
export function useMediaQuery(query: string): boolean | null {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore<boolean | null>(
    subscribe,
    () => window.matchMedia(query).matches,
    () => null,
  );
}
