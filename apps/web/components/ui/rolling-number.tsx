'use client';

import { useState } from 'react';

/**
 * A number that rolls when it changes: up to a bigger one, down to a smaller
 * one. At rest, and on first render, it is plain text. `prefix` and `suffix`
 * (`+`, `%`) are part of what rolls.
 */
export function RollingNumber({
  value,
  prefix = '',
  suffix = '',
}: {
  value: number;
  prefix?: string;
  suffix?: string;
}) {
  const [seen, setSeen] = useState<{ value: number; last: number | null }>({ value, last: null });
  if (seen.value !== value) setSeen({ value, last: seen.value });
  const text = (n: number) => (
    <>
      {prefix}
      {n}
      {suffix}
    </>
  );
  const { last } = seen;
  if (last === null) return text(value);
  return (
    <span className="motion-roll" data-way={value > last ? 'up' : 'down'}>
      <span
        key={`from-${last}-${value}`}
        aria-hidden
        className="motion-roll-out"
        onAnimationEnd={() => setSeen({ value, last: null })}
      >
        {text(last)}
      </span>
      <span key={`to-${value}`} className="motion-roll-in">
        {text(value)}
      </span>
    </span>
  );
}
