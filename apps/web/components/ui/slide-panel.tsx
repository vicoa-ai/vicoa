'use client';

import { useRef, useState, type CSSProperties, type HTMLAttributes } from 'react';
import { BeforeChange } from '@/components/ui/before-change';
import { collapsePhaseFor, settledCollapsePhase, type CollapsePhase } from '@/lib/collapse-phase';
import { motionTiming, playLayoutMotion } from '@/lib/layout-motion';
import { cn } from '@/lib/utils';

const SLIDE = 'slide-panel';

/** `useCollapsePhase` for a panel that slides: the returned callback settles it
 *  once the slide is over. */
function useSlidePhase(open: boolean): [CollapsePhase, () => void] {
  const [phase, setPhase] = useState<CollapsePhase>(open ? 'open' : 'closed');
  const next = collapsePhaseFor(phase, open);
  if (next !== phase) setPhase(next);
  return [next, () => setPhase(settledCollapsePhase)];
}

const atWidth = (width: number): Keyframe => ({
  width: `${width}px`,
  flex: `0 0 ${width}px`,
  minWidth: '0px',
  maxWidth: 'none',
});

/** One animation of a slide, which `isSliding` and `stopSlide` know it by. */
export function slideStep(panel: HTMLElement, keyframes: Keyframe[], way: 'in' | 'out'): Animation {
  return panel.animate(keyframes, { id: SLIDE, ...motionTiming(`panel-${way}`) });
}

/** `to` is measured before the slide: `playLayoutMotion` fixes boxes in place,
 *  and a panel as wide as its content would lose its width to that. */
export function widthStep(panel: HTMLElement, from: number, to: number, way: 'in' | 'out'): Animation {
  return slideStep(panel, [atWidth(from), atWidth(to)], way);
}

export function isSliding(panel: HTMLElement): boolean {
  return panel.getAnimations().some((animation) => animation.id === SLIDE);
}

export function stopSlide(panel: HTMLElement): void {
  for (const animation of panel.getAnimations()) if (animation.id === SLIDE) animation.cancel();
}

/**
 * A panel at the side of a row that slides in from that side and back out,
 * while what is beside it takes or gives the room. Put away, it renders
 * nothing. On the left it can take the width of its content; on the right,
 * `className` or `style` gives it one. What must stay at the window's edge while
 * a right panel slides adds `--panel-cut` to its `right`.
 */
export function SlidePanel({
  open,
  side,
  className,
  style,
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement> & {
  open: boolean;
  side: 'left' | 'right';
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [phase, settle] = useSlidePhase(open);
  const moving = phase === 'opening' || phase === 'closing';

  const play = (from: number) => {
    const panel = ref.current;
    const content = contentRef.current;
    if (!panel || !content || !moving) return;
    stopSlide(panel);
    // The content keeps its full width and moves; the panel clips it.
    if (phase === 'opening') {
      content.style.removeProperty('width');
      content.style.width = `${panel.getBoundingClientRect().width}px`;
    } else if (!content.style.width) {
      content.style.width = `${from}px`;
    }
    if (side === 'right') {
      panel.style.containerType = 'inline-size';
      content.style.setProperty('--panel-cut', `calc(${content.style.width} - 100cqw)`);
    }
    const to = panel.getBoundingClientRect().width;
    void playLayoutMotion(() => [widthStep(panel, from, to, phase === 'opening' ? 'in' : 'out')]).then(() => {
      if (isSliding(panel)) return;
      content.style.removeProperty('width');
      content.style.removeProperty('--panel-cut');
      panel.style.removeProperty('container-type');
      settle();
    });
  };

  return (
    <BeforeChange of={phase} read={() => ref.current?.getBoundingClientRect().width ?? 0} play={play}>
      {phase !== 'closed' && (
        <div
          ref={ref}
          data-panel={phase}
          {...rest}
          className={cn('flex min-h-0 shrink-0', className, moving && 'overflow-hidden', side === 'left' && 'justify-end')}
          style={phase === 'closing' ? { ...style, width: 0, minWidth: 0, flex: '0 0 0px' } : style}
        >
          <div ref={contentRef} className="flex min-h-0 w-full shrink-0">
            {children}
          </div>
        </div>
      )}
    </BeforeChange>
  );
}
