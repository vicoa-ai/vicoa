import { describe, expect, it } from 'vitest';

import { fitRow } from './fit-row';

const row = (widths: number[], available: number, total = widths.length) =>
  fitRow({ widths, total, available, gap: 6, moreWidth: 40 });

describe('fitRow', () => {
  it('shows every item when they fit exactly', () => {
    expect(row([100, 100, 100], 312)).toBe(3);
  });

  it('keeps room for "+N" once an item is left out', () => {
    expect(row([100, 100, 100], 311)).toBe(2);
    expect(row([100, 100, 100], 251)).toBe(1);
  });

  it('keeps room for "+N" when there are more items than were measured', () => {
    expect(row([100, 100, 100], 312, 5)).toBe(2);
    expect(row([100, 100, 100], 358, 5)).toBe(3);
  });

  it('still shows the last item when only "+N" would not have fit', () => {
    expect(row([100, 40], 146)).toBe(2);
  });

  it('always shows the first item, however narrow the row', () => {
    expect(row([300, 100], 120)).toBe(1);
    expect(row([], 120)).toBe(0);
  });
});
