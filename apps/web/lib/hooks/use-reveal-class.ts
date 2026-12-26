'use client';

import { useState } from 'react';

/**
 * The class that fades content in where a skeleton or a spinner was. Undefined
 * when there was nothing to wait for, so content from the cache paints at once.
 */
export function useRevealClass(loading: boolean): string | undefined {
  const [waited, setWaited] = useState(loading);
  if (loading && !waited) setWaited(true);
  return waited && !loading ? 'motion-fade-in' : undefined;
}
