'use client';

import { useEffect, useRef, useState } from 'react';

import { downloadErrorMessage, fetchFileSlices, FileDownloadError } from './file-download';
import { rpcReadFileRange, rpcStatFile } from './rpc';

/** The file is held whole in memory, and off this machine it crosses the relay
 *  first; a bigger one is better downloaded. */
const MAX_BLOB_BYTES = 50 * 1024 * 1024;

export type FileBlob =
  | { kind: 'loading'; received: number; total: number | null }
  | { kind: 'ready'; url: string; size: number }
  | { kind: 'too_large'; size: number }
  | { kind: 'error'; message: string };

const LOADING: FileBlob = { kind: 'loading', received: 0, total: null };

/**
 * A project file, whole, as an object URL typed `mime`. Mount one per file.
 * `version` changes when the file may have: it is fetched again only if it
 * did, so a PDF being read keeps its page.
 */
export function useFileBlob({
  machineId,
  cwd,
  path,
  mime,
  version,
}: {
  machineId: string | null;
  cwd: string | null;
  path: string;
  mime: string;
  version: object | null;
}): FileBlob {
  const [blob, setBlob] = useState<FileBlob>(LOADING);
  const loaded = useRef<{ url: string; size: number; mtime: number } | null>(null);

  useEffect(
    () => () => {
      if (loaded.current) URL.revokeObjectURL(loaded.current.url);
      loaded.current = null;
    },
    [],
  );

  useEffect(() => {
    if (!machineId || !cwd || !version) return;
    let cancelled = false;
    const load = async () => {
      const { size, mtime } = await rpcStatFile(machineId, cwd, path);
      const before = loaded.current;
      if (cancelled || (before?.size === size && before.mtime === mtime)) return;
      if (size > MAX_BLOB_BYTES) {
        setBlob({ kind: 'too_large', size });
        return;
      }
      const { parts } = await fetchFileSlices({
        readSlice: (offset, length) => rpcReadFileRange(machineId, cwd, path, offset, length),
        isCancelled: () => cancelled,
        onProgress: (received, total) => {
          if (!cancelled && !loaded.current) setBlob({ kind: 'loading', received, total });
        },
      });
      if (cancelled) return;
      // Copied into plain ArrayBuffers, the only kind `Blob` is typed to take.
      const url = URL.createObjectURL(new Blob(parts.map((part) => new Uint8Array(part)), { type: mime }));
      if (before) URL.revokeObjectURL(before.url);
      loaded.current = { url, size, mtime };
      setBlob({ kind: 'ready', url, size });
    };
    load().catch((err: unknown) => {
      if (cancelled || (err instanceof FileDownloadError && err.code === 'cancelled')) return;
      setBlob({ kind: 'error', message: downloadErrorMessage(err) });
    });
    return () => {
      cancelled = true;
    };
  }, [machineId, cwd, path, mime, version]);

  return blob;
}
