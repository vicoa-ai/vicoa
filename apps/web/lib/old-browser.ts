const UPDATE_HINT =
  'Your browser is older than Vicoa supports. Update to Chrome 111, Safari 16.4 or newer.';

/**
 * Whether the browser is below the minimum Tailwind CSS 4 is built for
 * (https://tailwindcss.com/docs/compatibility). Asks for features, not a version:
 * browsers built on Chromium report versions of their own.
 */
export function isBrowserTooOld(): boolean {
  if (typeof window === 'undefined') return false;
  const mixesColors = CSS.supports('color', 'color-mix(in srgb, red, red)');
  const registersProperties = 'CSSPropertyRule' in window;
  return !(mixesColors && registersProperties);
}

export function errorScreenCopy(whatHappened: string): { title: string; body: string } {
  return isBrowserTooOld()
    ? { title: 'Update your browser', body: `${whatHappened} ${UPDATE_HINT}` }
    : { title: 'Something went wrong', body: `${whatHappened} Reloading usually fixes it.` };
}
