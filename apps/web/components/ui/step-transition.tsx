'use client';

import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { cn } from '@/lib/utils';

type Heading = 1 | -1;

export interface StepSlide<Step> {
  /** The step to draw. Trails the current one until the old step has left. */
  shown: Step;
  /** The old step is on its way out. Ignore a second Next until it has gone. */
  leaving: boolean;
  /** Null until the first change: the step a flow opens on doesn't slide in. */
  heading: Heading | null;
  nodeRef: RefObject<HTMLDivElement | null>;
}

/**
 * Drives `<StepTransition>` for a flow whose current step is `step`. Steps given
 * as numbers know their order, so going back slides the other way; named ones
 * always move forward.
 */
export function useStepSlide<Step extends string | number>(step: Step): StepSlide<Step> {
  const nodeRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(step);
  const [arrivedFrom, setArrivedFrom] = useState<Heading | null>(null);
  const leaving = shown !== step;
  const heading: Heading = typeof step === 'number' && typeof shown === 'number' && step < shown ? -1 : 1;

  useLayoutEffect(() => {
    const node = nodeRef.current;
    if (!leaving || !node) return;
    let stale = false;
    void Promise.allSettled(node.getAnimations().map((animation) => animation.finished)).then(() => {
      if (stale) return;
      setArrivedFrom(heading);
      setShown(step);
    });
    return () => {
      stale = true;
    };
  }, [leaving, heading, step]);

  return { shown, leaving, heading: leaving ? heading : arrivedFrom, nodeRef };
}

/** The sliding area of a flow. Draw `slide.shown` in it, not the current step. */
export function StepTransition<Step extends string | number>({
  slide,
  className,
  children,
}: {
  slide: StepSlide<Step>;
  className?: string;
  children: ReactNode;
}) {
  const { shown, leaving, heading, nodeRef } = slide;
  const style: CSSProperties & Record<'--motion-direction', number> = {
    '--motion-direction': heading ?? 1,
  };
  return (
    <div
      key={shown}
      ref={nodeRef}
      data-state={leaving ? 'leaving' : heading === null ? 'initial' : 'arrived'}
      style={style}
      className={cn('motion-step', className)}
    >
      {children}
    </div>
  );
}
