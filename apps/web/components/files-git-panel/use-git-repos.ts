'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { rpcGitRepos, type GitRepo } from './rpc';

/** Null until known; `[]` when the machine can't say (offline, or an older daemon). */
export function useGitRepos(args: { machineId: string | null; cwd: string | null }): {
  repos: GitRepo[] | null;
  refresh: () => void;
} {
  const { machineId, cwd } = args;
  const [repos, setRepos] = useState<GitRepo[] | null>(null);
  const loadRef = useRef(0);
  const refresh = useCallback(async () => {
    loadRef.current += 1;
    const load = loadRef.current;
    if (!machineId || !cwd) return;
    try {
      const found = await rpcGitRepos(machineId, cwd);
      if (load === loadRef.current) setRepos(found);
    } catch {
      if (load === loadRef.current) setRepos((known) => known ?? []);
    }
  }, [machineId, cwd]);
  useEffect(() => {
    setRepos(null);
    void refresh();
  }, [refresh]);
  return { repos, refresh };
}
