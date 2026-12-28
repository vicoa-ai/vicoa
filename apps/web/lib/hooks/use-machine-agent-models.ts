'use client';

import { useEffect, useState } from 'react';
import type { getBackendAPI, MachineAgentModelsCache } from '@/lib/backend-api';

export const NO_LISTS: MachineAgentModelsCache = { models: {}, modes: {} };

const lastLists = new Map<string, MachineAgentModelsCache>();

/**
 * The machine's cached model lists (`getMachineAgentModels`), fetched when
 * `machineId` is given, and the ones last fetched until then. `null` without a
 * machine and until its first lists arrive; a failed fetch leaves them empty.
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
      .then((cache) => {
        lastLists.set(machineId, cache);
        return cache;
      })
      .catch((err: unknown): MachineAgentModelsCache => {
        console.warn('Failed to load the machine model lists:', err);
        return lastLists.get(machineId) ?? NO_LISTS;
      })
      .then((cache) => {
        if (!cancelled) setLoaded({ machineId, cache });
      });
    return () => {
      cancelled = true;
    };
  }, [api, machineId]);
  if (!machineId) return null;
  return loaded?.machineId === machineId ? loaded.cache : (lastLists.get(machineId) ?? null);
}
