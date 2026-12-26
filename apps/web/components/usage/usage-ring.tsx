/**
 * A percent drawn as a ring, filling clockwise from the top. `pct === null`
 * draws the track alone, for a count with no known maximum.
 */
export function UsageRing({ pct, size = 14 }: { pct: number | null; size?: number }) {
  const r = size / 2 - 1.5;
  const c = 2 * Math.PI * r;
  const clamped = pct === null ? null : Math.max(0, Math.min(100, pct));
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0" aria-hidden>
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        strokeWidth={1.5}
        className="stroke-foreground/15"
      />
      {clamped !== null && (
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={1.5}
          strokeLinecap="round"
          className="stroke-muted-foreground transition-[stroke-dashoffset] duration-500"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - clamped / 100)}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      )}
    </svg>
  );
}
