import { describe, expect, it, vi } from 'vitest';
import type { LimitsResponse, MachineSummary } from '@/lib/backend-api';
import {
  byLeastRecentlySeen,
  machineAllowance,
  machineLimitReason,
  machineRoomWatcher,
} from './machine-limit';

const NOW = Date.parse('2026-12-27T12:00:00Z');

function limits(used: number, limit: number | null): LimitsResponse {
  return {
    limits: [
      {
        key: 'machines',
        label: 'Machines',
        unit: 'count',
        period: 'total',
        used,
        limit,
        remaining: limit === null ? null : Math.max(limit - used, 0),
        unlimited: limit === null,
      },
    ],
  };
}

function machine(id: string, lastSeen: string | null): MachineSummary {
  return { machine_id: id, last_heartbeat_at: lastSeen, recent_directories: [] };
}

describe('machineAllowance', () => {
  it('is full at the cap, and above it for an account from before the cap', () => {
    expect(machineAllowance(limits(1, 2))).toEqual({ used: 1, limit: 2, full: false });
    expect(machineAllowance(limits(2, 2))?.full).toBe(true);
    expect(machineAllowance(limits(3, 2))?.full).toBe(true);
  });

  it('is nothing to show when unlimited or unknown', () => {
    expect(machineAllowance(limits(9, null))).toBeNull();
    expect(machineAllowance(undefined)).toBeNull();
    expect(machineAllowance({ limits: [] })).toBeNull();
  });
});

describe('machineLimitReason', () => {
  it("names the plan's number, and falls back to the server's sentence", () => {
    expect(machineLimitReason(limits(2, 2), 'refused')).toBe('You can connect 2 machines for free.');
    expect(machineLimitReason(limits(1, 1), 'refused')).toBe('You can connect 1 machine for free.');
    expect(machineLimitReason(undefined, 'refused')).toBe('refused');
  });
});

describe('byLeastRecentlySeen', () => {
  it('puts the machine most likely to be given up on top', () => {
    const online = new Date(NOW - 5_000).toISOString();
    const order = byLeastRecentlySeen(
      [
        machine('online', online),
        machine('last-week', '2026-12-20T12:00:00Z'),
        machine('never', null),
        machine('last-spring', '2026-04-01T12:00:00Z'),
      ],
      NOW,
    ).map((m) => m.machine_id);
    expect(order).toEqual(['never', 'last-spring', 'last-week', 'online']);
  });
});

describe('machineRoomWatcher', () => {
  it.each([
    ['a freed machine', limits(1, 2)],
    ['an upgrade', limits(2, null)],
  ])('reconnects after %s', async (_, response) => {
    const reconnect = vi.fn();
    const look = machineRoomWatcher({ readLimits: async () => response, reconnect });
    expect(await look()).toBe(true);
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  it('leaves the daemon alone while the plan is full or unknown', async () => {
    const reconnect = vi.fn();
    const full = machineRoomWatcher({ readLimits: async () => limits(2, 2), reconnect });
    const unlisted = machineRoomWatcher({ readLimits: async () => ({ limits: [] }), reconnect });
    const offline = machineRoomWatcher({
      readLimits: async () => {
        throw new Error('offline');
      },
      reconnect,
    });
    expect([await full(), await unlisted(), await offline()]).toEqual([false, false, false]);
    expect(reconnect).not.toHaveBeenCalled();
  });

  it('restarts once when a removal and a focus arrive together, and looks again later', async () => {
    const reconnect = vi.fn();
    const look = machineRoomWatcher({ readLimits: async () => limits(1, 2), reconnect });
    expect(await Promise.all([look(), look()])).toEqual([true, false]);
    expect(reconnect).toHaveBeenCalledTimes(1);
    expect(await look()).toBe(true);
  });
});
