'use client';

import { useLayoutEffect, useState, type RefObject } from 'react';
import { collapsePhaseFor, settledCollapsePhase, type CollapsePhase } from '@/lib/collapse-phase';

/**
 * Keeps something on screen until its way out has played: draw it with
 * `data-phase` while the phase is not `closed`. Open on first render, it is
 * simply there. `instant` skips the motion for this change.
 */
export function useCollapsePhase(
  ref: RefObject<HTMLElement | null>,
  open: boolean,
  instant = false,
): CollapsePhase {
  const [phase, setPhase] = useState<CollapsePhase>(open ? 'open' : 'closed');
  const moved = collapsePhaseFor(phase, open);
  const next = instant ? settledCollapsePhase(moved) : moved;
  if (next !== phase) setPhase(next);

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || settledCollapsePhase(phase) === phase) return;
    let stale = false;
    // Asked of the browser rather than a timer: with nothing running (reduced
    // motion, a hidden parent) this settles straight away.
    void Promise.allSettled(node.getAnimations().map((animation) => animation.finished)).then(() => {
      if (!stale) setPhase(settledCollapsePhase);
    });
    return () => {
      stale = true;
    };
  }, [ref, phase]);

  return phase;
}
