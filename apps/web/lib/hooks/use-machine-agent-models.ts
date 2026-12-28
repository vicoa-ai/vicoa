'use client';

import { useEffect, useState } from 'react';
import type { getBackendAPI, MachineAgentModelsCache } from '@/lib/backend-api';

export const NO_LISTS: MachineAgentModelsCache = { models: {}, modes: {} };

/**
 * The machine's cached model lists (`getMachineAgentModels`), fetched when
 * `machineId` is given. `null` without a machine and until the lists arrive;
 * a failed fetch leaves them empty.
 */
export function useMachineAgentModels(
  api: ReturnType<typeof getBackendAPI> | null,
  machineId: string | null,
): MachineAgentModelsCache | null {
  const [loaded, setLoaded] = useState<{ machineId: string; cache: MachineAgentModelsCache } | null>(null);
  useEffect(() => {
    if (!api || !machineId) return;
    let cancelled = false;
    api
      .getMachineAgentModels(machineId)
      .catch((err: unknown): MachineAgentModelsCache => {
        console.warn('Failed to load the machine model lists:', err);
        return NO_LISTS;
      })
      .then((cache) => {
        if (!cancelled) setLoaded({ machineId, cache });
      });
    return () => {
      cancelled = true;
    };
  }, [api, machineId]);
  return machineId && loaded?.machineId === machineId ? loaded.cache : null;
}
