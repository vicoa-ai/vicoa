'use client';

import { useCallback, useRef } from 'react';

/** Two agents at work pass each other on every message: after the first of a
 *  run of such changes, the rest are quiet. */
const CALM_MS = 4000;

/**
 * For `<FlipList when>` on a list that live work keeps reordering: a row that
 * comes or goes always moves the others along, a mere change of order only when
 * the list has been still for a while. `members` is the same for the same rows
 * in any order.
 */
export function useCalmReorder(members: string): () => boolean {
  const membersRef = useRef(members);
  const reorderedAtRef = useRef(-Infinity);
  return useCallback(() => {
    const sameRows = membersRef.current === members;
    membersRef.current = members;
    if (!sameRows) return true;
    const now = performance.now();
    const calm = now - reorderedAtRef.current > CALM_MS;
    reorderedAtRef.current = now;
    return calm;
  }, [members]);
}
