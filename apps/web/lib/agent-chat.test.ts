import { describe, expect, it, vi } from 'vitest';

vi.mock('posthog-js', () => ({ default: { capture: vi.fn() } }));

import { machineForAgent } from '@/lib/agent-chat';
import type { MachineSummary } from '@/lib/backend-api';

const NOW = Date.parse('2026-01-01T12:00:00.000Z');

const machine = (id: string, online: boolean): MachineSummary => ({
  machine_id: id,
  recent_directories: [],
  last_heartbeat_at: online ? new Date(NOW).toISOString() : '2025-12-01T00:00:00.000Z',
});

const pick = (machines: MachineSummary[], preferred: string | null, local: string | null) =>
  machineForAgent({ default_machine_id: preferred }, machines, local, NOW)?.machine_id ?? null;

describe('machineForAgent', () => {
  const studio = machine('studio', true);
  const laptop = machine('laptop', true);
  const asleep = machine('asleep', false);

  it("goes to the agent's own computer, even one that is offline", () => {
    expect(pick([studio, laptop, asleep], 'asleep', 'laptop')).toBe('asleep');
  });

  it('else to this one, else to one that is online', () => {
    expect(pick([studio, laptop], null, 'laptop')).toBe('laptop');
    expect(pick([asleep, studio], 'gone', 'asleep')).toBe('studio');
    expect(pick([asleep], null, null)).toBe('asleep');
    expect(pick([], null, 'laptop')).toBeNull();
  });
});
