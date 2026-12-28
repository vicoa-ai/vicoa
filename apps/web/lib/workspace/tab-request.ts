import { useLayoutEffect } from 'react';

/** Something asked of a tab that may not be open yet: the one on screen takes it,
 *  or else the next to open. */
export function tabRequest<Request>(): {
  ask: (request: Request) => void;
  /** `take` is to stay the same between renders. */
  useTake: (take: (request: Request) => void) => void;
} {
  let asked: { request: Request } | null = null;
  const listeners = new Set<() => void>();
  return {
    ask(request) {
      asked = { request };
      for (const listener of listeners) listener();
    },
    useTake(take) {
      useLayoutEffect(() => {
        const takeAsked = () => {
          if (!asked) return;
          const { request } = asked;
          asked = null;
          take(request);
        };
        takeAsked();
        listeners.add(takeAsked);
        return () => {
          listeners.delete(takeAsked);
        };
      }, [take]);
    },
  };
}
