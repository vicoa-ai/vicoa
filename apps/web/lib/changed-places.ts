/** Length of the longest run of rising numbers in `values`, gaps allowed. */
function longestRise(values: number[]): number {
  const ends: number[] = [];
  for (const value of values) {
    const at = ends.findIndex((end) => end >= value);
    ends[at === -1 ? ends.length : at] = value;
  }
  return ends.length;
}

/** How many rows of a list came, went or were moved between two orders of it.
 *  One row sent to the top counts as one, however many it passed. */
export function changedPlaces(before: string[], after: string[]): number {
  const was = new Map(before.map((name, index) => [name, index]));
  const stayed = after.flatMap((name) => was.get(name) ?? []);
  const gone = before.length - stayed.length;
  const added = after.length - stayed.length;
  return gone + added + stayed.length - longestRise(stayed);
}
