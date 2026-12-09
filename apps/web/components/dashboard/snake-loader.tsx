/**
 * The "working" mark beside a busy session: six dots in a two-column,
 * three-row grid, with a lit dot running clockwise around the edge and a
 * tail that fades behind it.
 */

/** The clockwise walk around the grid as [row, column], from the top left. */
const LOOP: ReadonlyArray<readonly [number, number]> = [
  [1, 1],
  [1, 2],
  [2, 2],
  [3, 2],
  [3, 1],
  [2, 1],
];

/** One lap of the loop. */
const LAP_MS = 1020;

export function SnakeLoader({ size = 12 }: { size?: number }) {
  const dot = Math.max(2, Math.floor(size / 6));
  const gap = Math.max(1, Math.round(size / 7));

  return (
    <div
      aria-hidden="true"
      className="flex flex-shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
    >
      <div
        className="grid"
        style={{ gridTemplateColumns: `repeat(2, ${dot}px)`, gridAutoRows: `${dot}px`, gap }}
      >
        {LOOP.map(([row, column], step) => (
          <span
            key={step}
            className="bg-current"
            style={{
              gridRow: row,
              gridColumn: column,
              animation: `working-dot ${LAP_MS}ms linear infinite`,
              // Negative, so each dot starts mid-cycle at its own place on the
              // loop rather than all of them waiting for their turn.
              animationDelay: `${(step / LOOP.length - 1) * LAP_MS}ms`,
            }}
          />
        ))}
      </div>
    </div>
  );
}
