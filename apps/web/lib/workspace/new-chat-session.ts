import { canonicalPath } from '@/lib/project-paths';
import { isClosedByDesign, resolveLiveState } from '@/lib/session-liveness';
import { rollupOf, type RollupSession } from './rollup';
import { workspaceOfRow, type SessionRowFields } from './workspace-key';

export interface MachineFolder {
  machineId: string;
  /** `~` allowed. */
  path: string;
}

/** The session to open a workspace on one of `folders` through, so a new chat
 *  can be added there: a workspace has no URL but its sessions'. Null when none
 *  will do. */
export function sessionForNewChat<T extends SessionRowFields & RollupSession>(
  sessions: readonly T[],
  folders: readonly MachineFolder[],
  machines: readonly { machine_id: string; last_heartbeat_at?: string | null }[],
  now: number,
): T | null {
  const usable = sessions.filter((session) => {
    if (isClosedByDesign(session.status)) return false;
    const { machineId, cwd } = workspaceOfRow(session);
    const inFolder = folders.some(
      (folder) => folder.machineId === machineId && canonicalPath(folder.path, session.home_dir) === cwd,
    );
    if (!inFolder) return false;
    const machine = machines.find((m) => m.machine_id === machineId);
    return resolveLiveState(session, machine, now) !== 'machine_offline';
  });
  return rollupOf(usable, now).latest;
}
