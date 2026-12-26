export type CollapsePhase = 'closed' | 'opening' | 'open' | 'closing';

const isOpenish = (phase: CollapsePhase): boolean => phase === 'opening' || phase === 'open';

export function collapsePhaseFor(phase: CollapsePhase, open: boolean): CollapsePhase {
  if (isOpenish(phase) === open) return phase;
  return open ? 'opening' : 'closing';
}

export function settledCollapsePhase(phase: CollapsePhase): CollapsePhase {
  return isOpenish(phase) ? 'open' : 'closed';
}
