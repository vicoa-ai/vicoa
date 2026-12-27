'use client';

import { useEffect, useRef } from 'react';
import { useDaemonCloudState } from '@/lib/desktop-daemon';
import {
  trackMachineLimitCleared,
  trackMachineLimitShown,
  type MachineLimitSurface,
} from '@/lib/desktop-telemetry';
import { machineRoomWatcher, onMachineRoom } from '@/lib/machine-limit';
import { refreshPlanLimits } from '@/lib/plan-limits';

/**
 * While the plan has no room for this computer, looks again whenever that may
 * have changed: an upgrade or a removed machine here, or the window coming
 * back into focus, which covers paying in the browser and freeing a machine
 * from another device. Both callbacks must be stable.
 */
export function useMachineLimitRecovery({
  surface,
  reconnect,
  onConnected,
}: {
  surface: MachineLimitSurface;
  reconnect: () => unknown;
  onConnected?: () => void;
}): void {
  const { status } = useDaemonCloudState();
  const refused = status === 'machine_limit';

  // Setup learns of a refusal from the daemon itself, up to a poll ahead of the
  // shell's status: room made in between is looked at once the status is here.
  const roomBeforeRefusal = useRef(false);
  useEffect(() => {
    if (refused) return;
    return onMachineRoom(() => {
      roomBeforeRefusal.current = true;
    });
  }, [refused]);

  useEffect(() => {
    if (!refused) return;
    const look = machineRoomWatcher({ readLimits: refreshPlanLimits, reconnect });
    const onChange = () => void look();
    if (roomBeforeRefusal.current) {
      roomBeforeRefusal.current = false;
      onChange();
    }
    const stopListening = onMachineRoom(onChange);
    window.addEventListener('focus', onChange);
    return () => {
      stopListening();
      window.removeEventListener('focus', onChange);
    };
  }, [refused, reconnect]);

  const met = useRef(false);
  useEffect(() => {
    if (status === 'machine_limit' && !met.current) {
      met.current = true;
      trackMachineLimitShown(surface);
    } else if (status === 'connected' && met.current) {
      met.current = false;
      trackMachineLimitCleared(surface);
      onConnected?.();
    }
  }, [status, surface, onConnected]);
}
