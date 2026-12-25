export const TREE_MIN_PX = 160;
export const TREE_DEFAULT_PX = 220;
export const FILE_MIN_PX = 320;

/** Null when there isn't room for both. */
export function treeColumnWidth(tabWidth: number, wanted: number): number | null {
  const max = tabWidth - FILE_MIN_PX;
  if (max < TREE_MIN_PX) return null;
  return Math.round(Math.min(Math.max(wanted, TREE_MIN_PX), max));
}
