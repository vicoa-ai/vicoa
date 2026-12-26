'use client';

import { useState } from 'react';

/** Tells the rows a list was first shown with from the ones that came later:
 *  only those play their way in. */
export function useArrivals(ids: string[]): (id: string) => boolean {
  const [first] = useState(() => new Set(ids));
  return (id) => !first.has(id);
}
