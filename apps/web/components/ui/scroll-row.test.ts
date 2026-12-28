import { describe, expect, it } from 'vitest';

import { edgesOf, scrollToShow } from './scroll-row';

describe('edgesOf', () => {
  it('marks neither end when everything fits', () => {
    expect(edgesOf({ start: 0, width: 250 }, 250)).toEqual({ start: 0, end: 0 });
  });

  it('marks only the end that has more', () => {
    expect(edgesOf({ start: 0, width: 250 }, 330)).toEqual({ start: 0, end: 36 });
    expect(edgesOf({ start: 80, width: 250 }, 330)).toEqual({ start: 36, end: 0 });
  });

  it('grows with the first pixels scrolled', () => {
    expect(edgesOf({ start: 10, width: 250 }, 330)).toEqual({ start: 10, end: 36 });
  });
});

describe('scrollToShow', () => {
  const visible = { start: 60, width: 250 };

  it('leaves an item that is in view alone', () => {
    expect(scrollToShow({ start: 120, width: 26 }, visible)).toBeNull();
  });

  it('scrolls to an item past either end, clear of the arrow', () => {
    expect(scrollToShow({ start: 300, width: 26 }, visible)).toBe(112);
    expect(scrollToShow({ start: 60, width: 26 }, visible)).toBe(24);
  });

  it('never scrolls before the start', () => {
    expect(scrollToShow({ start: 0, width: 26 }, visible)).toBe(0);
  });
});
