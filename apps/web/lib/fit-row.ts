/**
 * How many leading items of a one-line row fit in `available` px, keeping
 * `moreWidth` px for a "+N" when some of `total` stay out. The first item
 * always counts: the caller lets it shrink.
 */
export function fitRow({
  widths,
  total,
  available,
  gap,
  moreWidth,
}: {
  widths: number[];
  total: number;
  available: number;
  gap: number;
  moreWidth: number;
}): number {
  let used = 0;
  let fits = 0;
  for (const [index, width] of widths.entries()) {
    used += (index > 0 ? gap : 0) + width;
    const reserved = index + 1 < total ? gap + moreWidth : 0;
    if (used + reserved <= available) fits = index + 1;
  }
  return Math.max(fits, Math.min(widths.length, 1));
}
