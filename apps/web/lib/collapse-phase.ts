export type CollapsePhase = 'closed' | 'opening' | 'open' | 'closing';

const isOpenish = (phase: CollapsePhase): boolean => phase === 'opening' || phase === 'open';

/** The phase a section moves to when `open` changes; the same one when it already agrees. */
export function collapsePhaseFor(phase: CollapsePhase, open: boolean): CollapsePhase {
  if (isOpenish(phase) === open) return phase;
  return open ? 'opening' : 'closing';
}

/** Where a phase rests once its transition ends. */
export function settledCollapsePhase(phase: CollapsePhase): CollapsePhase {
  return isOpenish(phase) ? 'open' : 'closed';
}
