import type { DaemonCloudState } from '@/lib/desktop-daemon';

/**
 * Why the picked machine is offline, as far as the desktop app can tell.
 * `reconnecting`: its daemon had connected, but the heartbeat is old, such as
 * after sleep or a lost network. `plan_full`: the plan has no room for this
 * computer, which is worth saying whichever one is picked, since it can't be
 * picked itself. `unknown`: another computer, or no shell to ask.
 */
export type DesktopOfflineCause =
  | 'starting'
  | 'reconnecting'
  | 'stopped'
  | 'signed_out'
  | 'plan_full'
  | 'unknown';

export function desktopOfflineCause(
  { daemon, status }: Pick<DaemonCloudState, 'daemon' | 'status'>,
  /** Null when the account has no machine yet. */
  machineId: string | null,
  /** Null until the local daemon has said who it is. */
  localMachineId: string | null,
): DesktopOfflineCause {
  if (daemon === 'running' && status === 'machine_limit') return 'plan_full';
  if (machineId && localMachineId && localMachineId !== machineId) return 'unknown';
  const isThisComputer = machineId !== null && localMachineId === machineId;
  switch (daemon) {
    case 'idle':
    case 'starting':
    case 'restarting':
      return 'starting';
    case 'failed':
    case 'stopped':
      return 'stopped';
    case 'running':
      if (status === 'auth_failed') return 'signed_out';
      if (status === 'connecting') return 'starting';
      return status === 'connected' && isThisComputer ? 'reconnecting' : 'unknown';
    case null:
      return 'unknown';
  }
}
