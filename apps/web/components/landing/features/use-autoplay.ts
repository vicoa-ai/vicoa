import { useEffect, useRef, useState } from 'react';
import { useOnUse } from '../use-on-use';

/** Calls `next` again and again while the element is on screen, until someone uses it. */
export function useAutoplay<T extends HTMLElement>(ms: number, next: () => void) {
  const ref = useRef<T>(null);
  const latest = useRef(next);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    latest.current = next;
  });
  useEffect(() => {
    const box = ref.current;
    if (held || !box || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const sight = new IntersectionObserver(
      ([entry]) => {
        clearInterval(timer);
        if (entry.isIntersecting) timer = setInterval(() => latest.current(), ms);
      },
      { threshold: 0.4 },
    );
    sight.observe(box);
    return () => {
      clearInterval(timer);
      sight.disconnect();
    };
  }, [held, ms]);
  const onUse = useOnUse(() => setHeld(true));
  return { show: { ref, ...onUse }, held };
}
