'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from '@/lib/toast';
import { appsForTarget, groupOpenApps, loadOpenApps, openErrorMessage } from './open-in-apps';
import { basename } from './panel-parts';
import { rpcOpenPath, type OpenApp } from './rpc';

export interface OpenInTarget {
  machineId: string | null;
  /** The session's project directory (the daemon expands a leading `~`). */
  cwd: string | null;
  /** Project-relative path to open. `''` (the default) is the project root. */
  path?: string;
  /** `path` is a folder. Defaults to true for the project root. */
  isDir?: boolean;
}

/**
 * Loads the machine's app list and launches one: the state behind every
 * "Open in" surface.
 *
 * `apps` is empty while loading and when there is nothing to offer — callers
 * render nothing in both cases. File-only apps are already dropped when the
 * target is a folder (see `appsForTarget`).
 *
 * A launch that fails says so in a toast. `onOpened` gets the app's id once
 * the machine has confirmed the launch.
 */
export function useOpenIn(
  { machineId, cwd, path = '', isDir = path === '' }: OpenInTarget,
  onOpened?: (appId: string) => void,
) {
  const [loaded, setLoaded] = useState<OpenApp[] | null>(null);

  useEffect(() => {
    setLoaded(null);
    if (!machineId || !cwd) return;
    let cancelled = false;
    void loadOpenApps(machineId).then((apps) => {
      if (!cancelled) setLoaded(apps);
    });
    return () => {
      cancelled = true;
    };
  }, [machineId, cwd]);

  const openWith = useCallback(
    (appId: string) => {
      if (!machineId || !cwd) return;
      rpcOpenPath(machineId, cwd, path, appId)
        .then(() => onOpened?.(appId))
        .catch((err: unknown) => {
          toast.error(`Couldn't open ${basename(path || cwd)}`, { description: openErrorMessage(err) });
        });
    },
    [machineId, cwd, path, onOpened],
  );

  const apps = useMemo(() => appsForTarget(loaded ?? [], isDir), [loaded, isDir]);
  const groups = useMemo(() => groupOpenApps(apps), [apps]);
  const ready = !!machineId && !!cwd && apps.length > 0;
  return { apps, groups, ready, openWith };
}
