import { describe, expect, it } from 'vitest';
import { planModeOf } from './session-modes';

describe('planModeOf', () => {
  it('finds Plan mode by its plain or spec id', () => {
    expect(planModeOf(['default', 'plan'])).toBe('plan');
    const spec = 'https://agentclientprotocol.com/protocol/session-modes#plan';
    expect(planModeOf(['agent', spec])).toBe(spec);
  });

  it('is null for an agent without one', () => {
    expect(planModeOf(['default', 'bypassPermissions', 'planner'])).toBeNull();
    expect(planModeOf(undefined)).toBeNull();
  });
});
