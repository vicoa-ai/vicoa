'use client';

import { useMemo, useSyncExternalStore } from 'react';
import {
  EMPTY_WORKSPACE_FILES,
  getWorkspaceFiles,
  type WorkspaceFiles,
  type WorkspaceFilesSnapshot,
} from './workspace-files';

const noop = () => () => {};
const empty = () => EMPTY_WORKSPACE_FILES;

/** The shared files store for a workspace and its current snapshot; a null
 *  store (and an empty snapshot) without a machine and folder to read. */
export function useWorkspaceFiles(
  machineId: string | null,
  cwd: string | null,
): { store: WorkspaceFiles | null; snapshot: WorkspaceFilesSnapshot } {
  const store = useMemo(
    () => (machineId && cwd ? getWorkspaceFiles(machineId, cwd) : null),
    [machineId, cwd],
  );
  const snapshot = useSyncExternalStore(
    store?.subscribe ?? noop,
    store?.getSnapshot ?? empty,
    empty,
  );
  return { store, snapshot };
}
