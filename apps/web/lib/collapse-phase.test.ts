import { describe, expect, it } from 'vitest';
import { collapsePhaseFor, settledCollapsePhase } from './collapse-phase';

describe('collapsePhaseFor', () => {
  it('starts moving only when open changes', () => {
    expect(collapsePhaseFor('closed', true)).toBe('opening');
    expect(collapsePhaseFor('open', false)).toBe('closing');
    expect(collapsePhaseFor('open', true)).toBe('open');
    expect(collapsePhaseFor('closed', false)).toBe('closed');
  });

  it('turns around mid-way', () => {
    expect(collapsePhaseFor('closing', true)).toBe('opening');
    expect(collapsePhaseFor('opening', false)).toBe('closing');
  });

  it('keeps moving while open stays the same', () => {
    expect(collapsePhaseFor('opening', true)).toBe('opening');
    expect(collapsePhaseFor('closing', false)).toBe('closing');
  });
});

describe('settledCollapsePhase', () => {
  it('rests on the side it was heading to', () => {
    expect(settledCollapsePhase('opening')).toBe('open');
    expect(settledCollapsePhase('closing')).toBe('closed');
  });
});
