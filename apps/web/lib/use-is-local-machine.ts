'use client';

import { useEffect, useState } from 'react';

import { getDesktopShellBridge } from '@/lib/desktop-shell';
import { ensureLocalMachineId, getLocalMachineId } from '@/lib/local-machine';

/**
 * Whether `machineId` is the machine this desktop app runs on — the only one
 * the native folder dialog can pick a folder on. A folder picked there for any
 * other machine is a path on this one, which is how a project ends up linked
 * to a folder that doesn't exist where its sessions run. Always false in a
 * browser, and false until the local daemon has said who it is.
 */
export function useIsLocalMachine(machineId: string | null | undefined): boolean {
  const [localId, setLocalId] = useState<string | null>(() => getLocalMachineId());
  const hasBridge = getDesktopShellBridge() !== null;
  useEffect(() => {
    if (!hasBridge || localId) return;
    let cancelled = false;
    void ensureLocalMachineId().then((id) => {
      if (!cancelled) setLocalId(id);
    });
    return () => {
      cancelled = true;
    };
  }, [hasBridge, localId]);
  return hasBridge && !!machineId && localId === machineId;
}
