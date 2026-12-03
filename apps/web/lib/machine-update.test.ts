import { describe, expect, it } from 'vitest';

import type { MachineSummary } from '@/lib/backend-api';
import { mergeMachineUpdate } from '@/lib/machine-update';
import type { MachineBody } from '@/lib/ws-client';

const row = (machine_id: string, over: Partial<MachineSummary> = {}): MachineSummary => ({
  machine_id,
  display_name: machine_id,
  last_heartbeat_at: '2026-12-03T10:00:00Z',
  metadata: { recent_directories: ['/old'] },
  recent_directories: ['/old'],
  position: null,
  ...over,
});

const frame = (id: string, over: Partial<MachineBody> = {}): MachineBody => ({
  t: 'machine-update',
  id,
  display_name: id,
  hostname: null,
  platform: null,
  home_dir: null,
  last_heartbeat_at: '2026-12-03T10:05:00Z',
  machine_metadata: null,
  created_at: null,
  updated_at: '2026-12-03T10:05:00Z',
  ...over,
});

describe('mergeMachineUpdate', () => {
  it('refreshes the heartbeat in place, keeping the order and the rank', () => {
    const list = [row('b', { position: 0 }), row('a', { position: 1 })];
    const next = mergeMachineUpdate(list, frame('a'));
    expect(next.map((m) => m.machine_id)).toEqual(['b', 'a']);
    expect(next[1]).toMatchObject({ last_heartbeat_at: '2026-12-03T10:05:00Z', position: 1 });
    expect(next[0]).toBe(list[0]);
  });

  it('keeps the recent folders when the frame carries no metadata', () => {
    const [merged] = mergeMachineUpdate([row('a')], frame('a'));
    expect(merged.recent_directories).toEqual(['/old']);
    expect(merged.metadata).toEqual({ recent_directories: ['/old'] });
  });

  it('takes the recent folders from the frame\'s metadata when it has them', () => {
    const [merged] = mergeMachineUpdate(
      [row('a')],
      frame('a', { machine_metadata: { recent_directories: ['/new'] } }),
    );
    expect(merged.recent_directories).toEqual(['/new']);
  });

  it('puts a machine the list lacks last', () => {
    const next = mergeMachineUpdate([row('a')], frame('z'));
    expect(next.map((m) => m.machine_id)).toEqual(['a', 'z']);
    expect(next[1].recent_directories).toEqual([]);
  });
});
