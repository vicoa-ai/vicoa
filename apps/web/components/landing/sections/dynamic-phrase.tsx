'use client';

import { useEffect, useState } from 'react';

const PHRASES = ['from anywhere', 'with your team', 'while you sleep'];

const PHRASE_MS = 3600;

export function DynamicPhrase({ phrases = PHRASES }: { phrases?: string[] } = {}) {
  const [index, setIndex] = useState<number | null>(null);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = setInterval(() => setIndex((i) => ((i ?? 0) + 1) % phrases.length), PHRASE_MS);
    return () => clearInterval(timer);
  }, [phrases.length]);

  return (
    // Not animated until the first change, so the headline is there on load.
    <span
      key={index ?? 'first'}
      className={`inline-block whitespace-nowrap text-[#ffe1bd] ${index === null ? '' : 'site-phrase'}`}
    >
      {phrases[index ?? 0]}
    </span>
  );
}
