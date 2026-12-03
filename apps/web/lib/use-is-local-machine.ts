'use client';

import { useEffect, useState } from 'react';

import { getDesktopShellBridge } from '@/lib/desktop-shell';
import { ensureLocalMachineId, getLocalMachineId } from '@/lib/local-machine';

/**
 * The id of the machine this desktop app runs on, and whether that question
 * is settled: right away in a browser (there is none), once the local daemon
 * has answered in the desktop app (null when it can't say, e.g. not yet
 * registered with the cloud). Callers that pick a machine for the user wait
 * for `resolved` so "this computer" can win.
 */
export function useLocalMachineId(): { id: string | null; resolved: boolean } {
  const hasBridge = getDesktopShellBridge() !== null;
  const [id, setId] = useState<string | null>(() => getLocalMachineId());
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (!hasBridge || id) return;
    let cancelled = false;
    void ensureLocalMachineId().then((found) => {
      if (cancelled) return;
      setId(found);
      setAsked(true);
    });
    // Don't hold callers up on a daemon that is slow to answer: after a beat
    // they go on without "this computer" (a late answer still lands).
    const timer = setTimeout(() => {
      if (!cancelled) setAsked(true);
    }, 1500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [hasBridge, id]);
  return { id: hasBridge ? id : null, resolved: !hasBridge || !!id || asked };
}

/**
 * Whether `machineId` is the machine this desktop app runs on — the only one
 * the native folder dialog can pick a folder on. A folder picked there for any
 * other machine is a path on this one, which is how a project ends up linked
 * to a folder that doesn't exist where its sessions run. Always false in a
 * browser, and false until the local daemon has said who it is.
 */
export function useIsLocalMachine(machineId: string | null | undefined): boolean {
  const { id } = useLocalMachineId();
  return !!machineId && id === machineId;
}
