/** More rows than this at once is history catching up, not a reply arriving. */
const MAX_ARRIVING = 3;

/**
 * The rows that just arrived at the end of a list: what follows the last row the
 * list already had. Older history loaded above, a fold opened in the middle and
 * a list swapped for another one are not arrivals.
 */
export function arrivedKeys(previous: readonly string[], current: readonly string[]): string[] {
  const known = new Set(previous);
  const arrived: string[] = [];
  for (const key of current.toReversed()) {
    if (known.has(key)) return arrived.length > MAX_ARRIVING ? [] : arrived.reverse();
    arrived.push(key);
  }
  return [];
}
