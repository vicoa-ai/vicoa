/**
 * Older pages of a long session in the chat view: when the next one loads,
 * where the rows already on screen go when it lands, and what find reports
 * while part of the session isn't loaded yet.
 */

/**
 * Virtuoso's `firstItemIndex` before anything is prepended. Each prepend lowers
 * it by the number of rows added, which is how Virtuoso keeps the rows already
 * on screen in place; it must stay positive, so it starts far above any session.
 */
export const FIRST_ITEM_INDEX_BASE = 10_000_000;

/**
 * The `firstItemIndex` for `nextKeys`, given the list it replaces. The first
 * row of the old list that is still present marks the shift: if it moved down
 * by n rows, n rows were added above it. A changed key is skipped rather than
 * trusted, because a prepend can change the keys at the top (a date separator
 * is keyed by its first message, a tool run by its first call).
 */
export function shiftFirstItemIndex(
  prevKeys: readonly string[],
  prevFirstItemIndex: number,
  nextKeys: readonly string[],
): number {
  if (prevKeys.length === 0 || nextKeys.length === 0 || prevKeys[0] === nextKeys[0]) {
    return prevFirstItemIndex;
  }
  const positions = new Map<string, number>();
  nextKeys.forEach((key, index) => positions.set(key, index));
  for (let i = 0; i < prevKeys.length; i++) {
    const at = positions.get(prevKeys[i]);
    if (at === undefined) continue;
    const shifted = prevFirstItemIndex - (at - i);
    return shifted >= 0 ? shifted : prevFirstItemIndex;
  }
  return prevFirstItemIndex;
}

export interface RowBox {
  /** Virtuoso's `data-item-index`, which includes firstItemIndex. */
  itemIndex: number;
  top: number;
  bottom: number;
}

/**
 * The row to keep in place while an older page lands: the first one reaching
 * into the view, in list order. The list's first row is skipped, because a
 * prepend can change which row it is (the date separator moves to the top of
 * the new page), and its height then belongs to another row.
 */
export function pickPrependAnchor(rows: readonly RowBox[], viewTop: number, firstItemIndex: number): RowBox | null {
  return rows.find((row) => row.itemIndex !== firstItemIndex && row.bottom > viewTop) ?? null;
}

export type OlderPageResult = 'loaded' | 'failed' | 'skipped';

export type OlderPageTrigger =
  | { kind: 'reached-top' }
  | { kind: 'page-settled'; page: OlderPageResult };

export interface OlderPageState {
  /** False during first paint, when Virtuoso parks at the top while measuring. */
  viewReady: boolean;
  atTop: boolean;
  hasOlder: boolean;
  loading: boolean;
}

/**
 * Whether to request the next older page. Besides reaching the top, a page
 * that has landed and settled with the list still at the top asks for the
 * next one: the top was never left, so Virtuoso reports no change. Only after
 * a page that loaded, so a failing server isn't asked again in a loop.
 */
export function shouldLoadOlderPage(trigger: OlderPageTrigger, state: OlderPageState): boolean {
  if (trigger.kind === 'page-settled' && trigger.page !== 'loaded') return false;
  return state.viewReady && state.atTop && state.hasOlder && !state.loading;
}

export function transcriptHeaderMode(state: { hasOlder: boolean; loading: boolean }): 'spinner' | 'spacer' {
  return state.loading ? 'spinner' : 'spacer';
}

export type FindStatus = 'idle' | 'matches' | 'no-results' | 'loaded-only' | 'searching';

/**
 * What the find bar says. Find searches only the loaded rows, so with older
 * messages still on the server a miss means "not in what's loaded", and the
 * bar offers to search earlier instead of claiming the session has no match.
 */
export function findStatus(state: {
  query: string;
  matchCount: number;
  hasOlder: boolean;
  searchingEarlier: boolean;
}): FindStatus {
  if (!state.query.trim()) return 'idle';
  if (state.matchCount > 0) return 'matches';
  if (state.searchingEarlier) return 'searching';
  return state.hasOlder ? 'loaded-only' : 'no-results';
}

/** The next step of "search earlier": one older page at a time until a match or the start. */
export function searchEarlierStep(state: {
  matchCount: number;
  hasOlder: boolean;
  loading: boolean;
}): 'found' | 'at-start' | 'wait' | 'load' {
  if (state.matchCount > 0) return 'found';
  if (state.loading) return 'wait';
  return state.hasOlder ? 'load' : 'at-start';
}
