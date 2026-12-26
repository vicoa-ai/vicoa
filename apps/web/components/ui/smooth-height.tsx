'use client';

import { useRef, type ReactNode } from 'react';
import { BeforeChange } from '@/components/ui/before-change';
import { motionTiming } from '@/lib/layout-motion';

const HEIGHT = 'height';

/** A box that grows and shrinks to its new height when what it holds changes:
 *  a row of chips that starts a second line. `of` says when that is. */
export function SmoothHeight({
  of,
  className,
  children,
}: {
  of: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const play = (before: number) => {
    const box = ref.current;
    if (!box) return;
    for (const animation of box.getAnimations()) if (animation.id === HEIGHT) animation.cancel();
    const now = box.offsetHeight;
    if (now === before) return;
    // The margin keeps what sticks out of a chip's corner, its remove button.
    const clip = { overflow: 'clip', overflowClipMargin: '8px' };
    box.animate([{ ...clip, height: `${before}px` }, { ...clip, height: `${now}px` }], {
      id: HEIGHT,
      ...motionTiming('slide'),
    });
  };
  return (
    <BeforeChange of={of} read={() => ref.current?.offsetHeight ?? 0} play={play}>
      <div ref={ref} className={className}>
        {children}
      </div>
    </BeforeChange>
  );
}
