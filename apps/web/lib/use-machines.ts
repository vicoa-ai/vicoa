'use client';

/**
 * The caller's machines, as one SWR read that readers share (the sidebar's
 * machine badges and its Machines view). Like `useProjects`, a remount starts
 * from the last list while SWR revalidates behind it. Machines live on the
 * cloud backend, so the logged-out desktop (local daemon only) has nothing to
 * ask; the key goes null there, and when `enabled` is false, and SWR never
 * fetches.
 *
 * The list is kept live from the WebSocket's `machine-update` frames, not just
 * fetched: whether a machine is online is worked out from how old its
 * `last_heartbeat_at` is, so a list fetched once read every machine as offline
 * 90 seconds later, until a window focus refetched it. The server sends each
 * connected daemon's row to every open dashboard every 30 seconds, and a
 * reconnect replays what was missed.
 */

import { useCallback, useEffect, useRef } from 'react';
import useSWR, { type KeyedMutator } from 'swr';

import { getBackendAPI, type MachineSummary } from '@/lib/backend-api';
import { useMachineStream } from '@/lib/hooks/use-ws-stream';
import { machineDisplayName } from '@/lib/machine-display';
import { mergeMachineUpdate } from '@/lib/machine-update';
import { isDesktopLocal } from '@/lib/runtime-config';
import type { MachineBody } from '@/lib/ws-client';

export const MACHINES_KEY = 'machines';

export function useMachines(enabled: boolean = true): {
  /** undefined until the first load (or when the load failed with no cache). */
  machines: MachineSummary[] | undefined;
  /** Rewrites the shared list (a reorder) or, called bare, refetches it. */
  mutate: KeyedMutator<MachineSummary[]>;
} {
  const key = enabled && !isDesktopLocal() ? MACHINES_KEY : null;
  const { data, mutate } = useSWR<MachineSummary[]>(
    key,
    () => getBackendAPI(true).listMachines(),
    { shouldRetryOnError: false },
  );

  const dataRef = useRef(data);
  useEffect(() => {
    dataRef.current = data;
  }, [data]);
  const onMachineUpdated = useCallback(
    (body: MachineBody) => {
      const list = dataRef.current;
      if (!list) return;
      // A machine the list doesn't have yet (a daemon registered since the
      // fetch): fetch the list again, so it lands in the server's order
      // rather than wherever a frame would put it.
      if (!list.some((m) => m.machine_id === body.id)) {
        void mutate();
        return;
      }
      void mutate((current) => current && mergeMachineUpdate(current, body), {
        revalidate: false,
      });
    },
    [mutate],
  );
  useMachineStream({ enabled: key !== null, onMachineUpdated });

  return { machines: data, mutate };
}

/**
 * The label a row shows for the machine its sessions ran on, by machine id:
 * its display name, "Unknown machine" for sessions that carry none, and null
 * while the list has not loaded (so nothing flashes a placeholder id first).
 */
export function machineLabeler(
  machines: readonly MachineSummary[] | undefined,
): (machineId: string | null) => string | null {
  const byId = new Map((machines ?? []).map((m) => [m.machine_id, machineDisplayName(m)]));
  return (machineId) => {
    if (!machineId) return 'Unknown machine';
    if (!machines) return null;
    return byId.get(machineId) ?? machineDisplayName({ machine_id: machineId });
  };
}

