/** The plan's cap on machines. Its numbers come from the server (`GET /limits`), never from here. */

import type { LimitsResponse, MachineSummary } from '@/lib/backend-api';
import { isMachineOnline } from '@/lib/session-liveness';

export interface MachineAllowance {
  used: number;
  limit: number;
  full: boolean;
}

/** Null when machines are unlimited, or the limits aren't known. */
export function machineAllowance(limits: LimitsResponse | undefined): MachineAllowance | null {
  const row = limits?.limits.find((entry) => entry.key === 'machines');
  if (!row || row.limit === null) return null;
  return { used: row.used, limit: row.limit, full: row.used >= row.limit };
}

export function machineLimitReason(
  limits: LimitsResponse | undefined,
  serverSentence: string,
): string {
  const allowance = machineAllowance(limits);
  if (!allowance) return serverSentence;
  return `You can connect ${allowance.limit} ${allowance.limit === 1 ? 'machine' : 'machines'} for free.`;
}

function hasMachineRoom(limits: LimitsResponse): boolean {
  const known = limits.limits.some((entry) => entry.key === 'machines');
  return known && !machineAllowance(limits)?.full;
}

export function byLeastRecentlySeen(machines: MachineSummary[], now: number): MachineSummary[] {
  const seenAt = (machine: MachineSummary) =>
    machine.last_heartbeat_at ? Date.parse(machine.last_heartbeat_at) || 0 : 0;
  return [...machines].sort(
    (a, b) =>
      Number(isMachineOnline(a, now)) - Number(isMachineOnline(b, now)) || seenAt(a) - seenAt(b),
  );
}

/**
 * Returns a function that connects this computer if the plan has room for it,
 * and resolves true when it did. Overlapping calls do nothing.
 */
export function machineRoomWatcher(deps: {
  readLimits: () => Promise<LimitsResponse>;
  reconnect: () => unknown;
}): () => Promise<boolean> {
  let looking = false;
  return async () => {
    if (looking) return false;
    looking = true;
    try {
      if (!hasMachineRoom(await deps.readLimits())) return false;
      await deps.reconnect();
      return true;
    } catch {
      // Unknown is not room. The next focus or change looks again.
      return false;
    } finally {
      looking = false;
    }
  };
}

const ROOM_EVENT = 'vicoa:machine-room-changed';
const OPEN_EVENT = 'vicoa:open-machine-limit-dialog';

function listen(event: string, listener: () => void): () => void {
  window.addEventListener(event, listener);
  return () => window.removeEventListener(event, listener);
}

/** Something here may have made room: a machine was removed, or the plan was upgraded. */
export function announceMachineRoom(): void {
  window.dispatchEvent(new Event(ROOM_EVENT));
}

export const onMachineRoom = (listener: () => void) => listen(ROOM_EVENT, listener);

export function openMachineLimitDialog(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

export const onOpenMachineLimitDialog = (listener: () => void) => listen(OPEN_EVENT, listener);
