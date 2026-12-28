/** More rows than this at once is history catching up, not a reply arriving. */
const MAX_ARRIVING = 3;

/** The rows that just arrived at the end of a list: what follows the last row
 *  the list already had. */
export function arrivedKeys(previous: readonly string[], current: readonly string[]): string[] {
  const known = new Set(previous);
  const arrived: string[] = [];
  for (const key of [...current].reverse()) {
    if (known.has(key)) return arrived.length > MAX_ARRIVING ? [] : arrived.reverse();
    arrived.push(key);
  }
  return [];
}
