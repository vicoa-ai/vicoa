'use client';

import { useState } from 'react';

/** False until `value` first differs from what it was on mount: for motion that
 *  answers a change, and must not play when the page is just painting. */
export function useChanged(value: string | number | boolean | null): boolean {
  const [initial] = useState(value);
  const [changed, setChanged] = useState(false);
  if (!changed && value !== initial) setChanged(true);
  return changed;
}
