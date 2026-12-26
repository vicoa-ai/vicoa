/**
 * Panels that slide open and shut push the page beside them. A transcript or an
 * editor laid out again on every frame of that would re-wrap its text the whole
 * way, so the boxes that hold them are laid out once, at the size they end up
 * with, and ride along (`useLayoutHold`). Terminals are drawn in a layer of
 * their own and follow by measuring (`onLayoutFrame`).
 */

type Release = () => void;
/** Reads its box in the layout that is coming; the returned step fixes it there. */
type Hold = () => () => Release;

const holds = new Set<Hold>();
const measurers = new Set<() => void>();
const frameListeners = new Set<() => void>();
const running = new Set<Animation>();
let releases: Release[] = [];
let frame: number | null = null;

export function onLayoutHold(hold: Hold): () => void {
  holds.add(hold);
  return () => {
    holds.delete(hold);
  };
}

/** Calls back before a slide starts, with the page as it will end up: for a
 *  layout decided by a box's size, which must be made before the first frame. */
export function onLayoutAhead(measure: () => void): () => void {
  measurers.add(measure);
  return () => {
    measurers.delete(measure);
  };
}

/** Calls back on every frame while something slides, and once when it is done. */
export function onLayoutFrame(listener: () => void): () => void {
  frameListeners.add(listener);
  return () => {
    frameListeners.delete(listener);
  };
}

function release(): void {
  for (const undo of releases) undo();
  releases = [];
}

function tick(): void {
  for (const listener of frameListeners) listener();
  frame = running.size > 0 ? requestAnimationFrame(tick) : null;
}

function settle(animations: Animation[]): Promise<void> {
  return Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
    for (const animation of animations) running.delete(animation);
    if (running.size > 0) return;
    release();
    for (const listener of frameListeners) listener();
  });
}

/** Keeps the followers in step with animations that move what they follow. */
export function followAnimations(animations: Animation[]): Promise<void> {
  for (const animation of animations) running.add(animation);
  if (frame === null && running.size > 0) frame = requestAnimationFrame(tick);
  return settle(animations);
}

/**
 * Runs a slide. Call it from a layout effect, with the page already in its
 * final layout: `start` animates from the old one. Settles when it is over.
 */
export function playLayoutMotion(start: () => Animation[]): Promise<void> {
  release();
  for (const measure of measurers) measure();
  const fixes = [...holds].map((hold) => hold());
  releases = fixes.map((fix) => fix());
  return followAnimations(start());
}

/** A CSS time in milliseconds. The build rewrites `320ms` as `.32s`. */
export function cssTimeMs(value: string): number {
  const amount = Number.parseFloat(value);
  if (!Number.isFinite(amount)) return 0;
  return value.trim().endsWith('ms') ? amount : amount * 1000;
}

type Timing = 'panel-in' | 'panel-out' | 'slide' | 'surface-out';

/** A timing of styles/motion.css, for an animation started from code. */
export function motionTiming(token: Timing): KeyframeAnimationOptions {
  const tokens = getComputedStyle(document.documentElement);
  const ease = token.startsWith('panel') ? '--ease-slide' : '--ease-smooth';
  return {
    duration: cssTimeMs(tokens.getPropertyValue(`--motion-${token}`)),
    easing: tokens.getPropertyValue(ease).trim() || 'ease-out',
  };
}
