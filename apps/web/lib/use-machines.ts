'use client';

/**
 * The caller's machines, as one SWR read that readers share (the sidebar's
 * machine badges, for now). Like `useProjects`, a remount starts from the last
 * list while SWR revalidates behind it. Machines live on the cloud backend, so
 * the logged-out desktop (local daemon only) has nothing to ask; the key goes
 * null there, and when `enabled` is false, and SWR never fetches.
 */

import { useMemo } from 'react';
import useSWR from 'swr';

import { getBackendAPI, type MachineSummary } from '@/lib/backend-api';
import { machineDisplayName } from '@/lib/machine-display';
import { isDesktopLocal } from '@/lib/runtime-config';

export const MACHINES_KEY = 'machines';

export function useMachines(enabled: boolean = true): {
  /** undefined until the first load (or when the load failed with no cache). */
  machines: MachineSummary[] | undefined;
} {
  const { data } = useSWR<MachineSummary[]>(
    enabled && !isDesktopLocal() ? MACHINES_KEY : null,
    () => getBackendAPI(true).listMachines(),
    { shouldRetryOnError: false },
  );
  return { machines: data };
}

/**
 * The label a row shows for the machine its sessions ran on, by machine id:
 * its display name, "Unknown machine" for sessions that carry none, and null
 * while the list has not loaded (so nothing flashes a placeholder id first).
 */
export function useMachineLabels(enabled: boolean): (machineId: string | null) => string | null {
  const { machines } = useMachines(enabled);
  return useMemo(() => {
    const byId = new Map((machines ?? []).map((m) => [m.machine_id, machineDisplayName(m)]));
    return (machineId) => {
      if (!machineId) return 'Unknown machine';
      if (!machines) return null;
      return byId.get(machineId) ?? machineDisplayName({ machine_id: machineId });
    };
  }, [machines]);
}
