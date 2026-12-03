'use client';

/**
 * Pick a folder under a machine's home through the daemon's `list-files` RPC,
 * one level at a time — the web stand-in for a native folder dialog, which only
 * the desktop app has and only for its own machine. Used by the project "Set
 * location" step.
 *
 * Choosing and opening are separate, as in a native dialog: clicking a folder
 * selects it, its arrow (or a double click) opens it, and "Use this folder"
 * hands the choice back (`onChoose`). With nothing selected the choice is the
 * folder that is open, so opening a project's folder and confirming works too.
 * The breadcrumb goes back up.
 *
 * Rooted at `~`: the RPC refuses to list outside the folder it is given, and
 * the home is where projects live. A folder elsewhere is typed instead.
 * Hidden folders are left out to keep the list to likely checkouts.
 */

import { useEffect, useState } from 'react';
import { Check, ChevronRight, Folder, Loader2 } from 'lucide-react';

import { rpcListFiles } from '@/components/files-git-panel/rpc';
import { Button } from '@/components/ui/button';
import { StartEllipsisText } from '@/components/ui/start-ellipsis-text';
import { RpcError } from '@/lib/ws-client';
import { cn } from '@/lib/utils';

/** The part of a `~/…` path below the home (`''` for `~` itself), or null
 * for a path outside it. */
export function homeRelative(path: string): string | null {
  const trimmed = path.trim().replace(/\/+$/, '');
  if (trimmed === '~') return '';
  if (trimmed.startsWith('~/')) return trimmed.slice(2);
  return null;
}

/** A path below the home (`''` for the home itself) as `~/…`. */
function homePath(below: string): string {
  return below ? `~/${below}` : '~';
}

export function MachineFolderBrowser({
  machineId,
  start,
  onChoose,
}: {
  machineId: string;
  /** Where to open, relative to the home; falls back to the home itself when
   * that folder can't be listed. */
  start: string;
  /** The folder the user confirmed, as `~/…`. */
  onChoose: (path: string) => void;
}) {
  const [dir, setDir] = useState(start);
  // The folder clicked in the list, relative to the home; null means the open
  // folder itself is the choice.
  const [selected, setSelected] = useState<string | null>(null);
  const [folders, setFolders] = useState<string[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFolders(null);
    setFailed(false);
    rpcListFiles(machineId, '~', dir)
      .then((result) => {
        if (cancelled) return;
        setFolders(
          result.entries
            .filter((entry) => entry.type === 'dir' && !entry.name.startsWith('.'))
            .map((entry) => entry.name),
        );
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        // A suggested start that doesn't exist here: open the home instead.
        if (dir && err instanceof RpcError && err.code === 'path_not_found') {
          setDir('');
          return;
        }
        setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [machineId, dir]);

  const open = (next: string) => {
    setDir(next);
    setSelected(null);
  };

  const segments = dir ? dir.split('/') : [];
  const chosen = homePath(selected ?? dir);
  const rowClass =
    'flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-left text-xs focus-visible:bg-foreground/10 focus-visible:outline-none';

  return (
    <div className="rounded-md border border-border/70">
      <div className="flex min-w-0 flex-wrap items-center gap-0.5 border-b border-border/70 px-2 py-1.5 font-mono text-[11px] text-muted-foreground">
        <button
          type="button"
          onClick={() => open('')}
          className="cursor-pointer rounded px-1 hover:bg-accent hover:text-foreground"
        >
          ~
        </button>
        {segments.map((segment, i) => (
          <span key={`${i}:${segment}`} className="flex min-w-0 items-center gap-0.5">
            <ChevronRight className="size-3 shrink-0 opacity-60" />
            <button
              type="button"
              onClick={() => open(segments.slice(0, i + 1).join('/'))}
              className={cn(
                'max-w-40 cursor-pointer truncate rounded px-1 hover:bg-accent hover:text-foreground',
                i === segments.length - 1 && 'text-foreground',
              )}
            >
              {segment}
            </button>
          </span>
        ))}
      </div>
      <div className="custom-scrollbar max-h-52 overflow-y-auto p-1">
        {failed ? (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">Couldn&apos;t list this folder.</p>
        ) : folders === null ? (
          <div className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground">
            <Loader2 className="size-3 animate-spin" />
            Loading…
          </div>
        ) : folders.length === 0 ? (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">No folders here.</p>
        ) : (
          folders.map((name) => {
            const path = dir ? `${dir}/${name}` : name;
            const isSelected = selected === path;
            return (
              <div
                key={name}
                className={cn(
                  'flex items-center gap-0.5 rounded-sm transition-colors',
                  isSelected ? 'bg-accent' : 'hover:bg-foreground/[0.06] dark:hover:bg-foreground/10',
                )}
              >
                <button
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setSelected(path)}
                  onDoubleClick={() => open(path)}
                  className={rowClass}
                >
                  <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate font-mono">{name}</span>
                  {isSelected && <Check className="ml-auto size-3.5 shrink-0" />}
                </button>
                <button
                  type="button"
                  aria-label={`Open ${name}`}
                  title={`Open ${name}`}
                  onClick={() => open(path)}
                  className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:bg-foreground/10 focus-visible:outline-none"
                >
                  <ChevronRight className="size-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>
      <div className="flex items-center gap-2 border-t border-border/70 p-1.5">
        <StartEllipsisText
          value={chosen}
          className="min-w-0 flex-1 font-mono text-[11px] text-muted-foreground"
        />
        <Button
          type="button"
          size="sm"
          className="h-7 shrink-0 cursor-pointer text-xs"
          disabled={failed || folders === null}
          onClick={() => onChoose(chosen)}
        >
          Use this folder
        </Button>
      </div>
    </div>
  );
}
