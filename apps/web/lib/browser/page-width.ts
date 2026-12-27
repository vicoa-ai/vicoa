import type { CSSProperties } from 'react';

export type PageWidth = 'phone' | 'tablet';

export const PAGE_WIDTH_PX: Record<PageWidth, number> = { phone: 390, tablet: 768 };

/** On a whole pixel, so that text stays sharp. */
export function pageColumn(width: PageWidth | null): CSSProperties {
  if (width === null) return { left: 0, width: '100%' };
  const px = PAGE_WIDTH_PX[width];
  return { left: `max(0px, round(down, calc(50% - ${px / 2}px), 1px))`, width: `min(100%, ${px}px)` };
}

export function fitPage(width: PageWidth | null, room: number): CSSProperties {
  const px = width === null ? 0 : PAGE_WIDTH_PX[width];
  if (room <= 0 || room >= px) return { width: '100%', height: '100%' };
  const scale = room / px;
  return { width: px, height: `${100 / scale}%`, transform: `scale(${scale})`, transformOrigin: '0 0' };
}
