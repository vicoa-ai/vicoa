'use client';

// Whether a path an agent mentioned exists in the session's folder, and as
// what: one `stat-file` per distinct path, cached for the page.

import { useEffect, useState } from 'react';
import { ConcurrencyQueue } from '@/components/files-git-panel/concurrency';
import { rpcStatFile } from '@/components/files-git-panel/rpc';
import { RpcError } from '@/lib/ws-client';

export type ResolvedPathKind = 'file' | 'dir' | 'missing';

/** A path that wasn't there may be written later in the same turn; ask again
 *  after this long. A found one is kept: renames are rare, and a click on a
 *  moved file still opens the tab, which says it is gone. */
const MISSING_TTL_MS = 30_000;

// A long reply can name dozens of paths; this keeps them from queueing ahead
// of the RPCs the open file tabs need.
const queue = new ConcurrencyQueue(4);

interface Entry {
  kind: ResolvedPathKind | null;
  at: number;
  pending: Promise<ResolvedPathKind> | null;
}

const cache = new Map<string, Entry>();

function cacheKey(machineId: string, cwd: string, path: string): string {
  return `${machineId}\u0000${cwd}\u0000${path}`;
}

async function statPath(machineId: string, cwd: string, path: string): Promise<ResolvedPathKind> {
  try {
    await rpcStatFile(machineId, cwd, path);
    return 'file';
  } catch (error) {
    // The daemon only stats files; a folder answers `not_a_file`.
    if (error instanceof RpcError && error.code === 'not_a_file') return 'dir';
    return 'missing';
  }
}

function fresh(entry: Entry | undefined): ResolvedPathKind | null {
  if (!entry?.kind) return null;
  if (entry.kind === 'missing' && Date.now() - entry.at > MISSING_TTL_MS) return null;
  return entry.kind;
}

/** `path` is project-relative; `''` is the project folder itself. */
export function resolvePath(machineId: string, cwd: string, path: string): Promise<ResolvedPathKind> {
  if (path === '') return Promise.resolve('dir');
  const key = cacheKey(machineId, cwd, path);
  const entry = cache.get(key);
  const known = fresh(entry);
  if (known) return Promise.resolve(known);
  if (entry?.pending) return entry.pending;
  const pending = queue.run(() => statPath(machineId, cwd, path)).then((kind) => {
    cache.set(key, { kind, at: Date.now(), pending: null });
    return kind;
  });
  cache.set(key, { kind: entry?.kind ?? null, at: entry?.at ?? 0, pending });
  return pending;
}

export function peekResolvedPath(machineId: string, cwd: string, path: string): ResolvedPathKind | null {
  if (path === '') return 'dir';
  return fresh(cache.get(cacheKey(machineId, cwd, path)));
}

/**
 * What `path` is on the session's machine: null while unknown (or when there
 * is nothing to ask: no machine, no folder, or `path` null).
 */
export function useResolvedPath(
  machineId: string | null,
  cwd: string | null,
  path: string | null,
): ResolvedPathKind | null {
  const ready = !!machineId && !!cwd && path !== null;
  const [kind, setKind] = useState<ResolvedPathKind | null>(() =>
    ready ? peekResolvedPath(machineId, cwd, path) : null,
  );
  useEffect(() => {
    if (!machineId || !cwd || path === null) {
      setKind(null);
      return;
    }
    const cached = peekResolvedPath(machineId, cwd, path);
    setKind(cached);
    if (cached) return;
    let live = true;
    void resolvePath(machineId, cwd, path).then((next) => {
      if (live) setKind(next);
    });
    return () => {
      live = false;
    };
  }, [machineId, cwd, path]);
  return kind;
}
