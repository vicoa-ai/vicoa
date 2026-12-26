'use client';

import { useEffect, useState } from 'react';

const locations = [
  'from anywhere',
  'from your phone',
  'on your desktop',
  'from the couch',
  'on your commute',
  'while waiting',
  'in a taxi',
  'on the train',
  'at the airport',
  'on the bus',
  'during breaks',
  'at the park',
  'on the go',
  'during chores',
  'at the café',
  'while traveling',
  'on the bed',
  'during errands',
];

const PHRASE_MS = 3600;

export function DynamicPhrase({ phrases = locations }: { phrases?: string[] } = {}) {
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
