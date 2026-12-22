/** Geometry of the prompt rail (`PromptRail` in components/chat-view/prompt-rail.tsx). */

export const RAIL_MIN_PROMPTS = 2;
export const RAIL_MARK_GAP = 8;

/**
 * The closest two marks may sit, in px. A mark is 2px tall; nearer than this
 * and layout rounding draws two as one thicker bar, so neighbours share a mark.
 */
const MIN_MARK_GAP = 5;

/**
 * Room kept free above and below the rail, in px, so the preview card (about
 * 110px tall), centred on the first or last mark, stays inside the transcript.
 */
const PREVIEW_CLEARANCE = 72;

export function railHeight(count: number, transcriptHeight: number): number {
  const natural = Math.max(0, count - 1) * RAIL_MARK_GAP;
  return Math.min(natural, Math.max(64, transcriptHeight - 2 * PREVIEW_CLEARANCE));
}

export function railMarkCount(count: number, height: number): number {
  if (count <= 1) return count;
  const capacity = Math.floor(height / MIN_MARK_GAP) + 1;
  return Math.min(count, Math.max(2, capacity));
}

export function railMarkOf(index: number, count: number, markCount: number): number {
  if (markCount >= count || count <= 1) return index;
  return Math.round((index / (count - 1)) * (markCount - 1));
}

export function railFraction(index: number, count: number): number {
  if (count <= 1) return 0;
  return Math.min(1, Math.max(0, index / (count - 1)));
}

/**
 * The prompt nearest a pointer `offset` px below the rail's top. Resolves a
 * single prompt even where several share a mark.
 */
export function railPromptAt(offset: number, height: number, count: number): number | null {
  if (count <= 0) return null;
  if (count === 1 || height <= 0) return 0;
  const fraction = Math.min(1, Math.max(0, offset / height));
  return Math.round(fraction * (count - 1));
}

/** Item indices, both ends inclusive. */
export interface VisibleRows {
  start: number;
  end: number;
}

export function isTurnInView(promptRows: readonly number[], position: number, visible: VisibleRows | null): boolean {
  if (!visible) return false;
  const start = promptRows[position];
  if (start === undefined || start > visible.end) return false;
  const next = promptRows[position + 1];
  return next === undefined || next > visible.start;
}

export function currentTurn(promptRows: readonly number[], visible: VisibleRows | null): number | null {
  if (!visible || promptRows.length === 0) return null;
  let above: number | null = null;
  for (let position = 0; position < promptRows.length; position++) {
    const row = promptRows[position] ?? 0;
    if (row >= visible.start) return row <= visible.end ? position : above;
    above = position;
  }
  return above;
}
