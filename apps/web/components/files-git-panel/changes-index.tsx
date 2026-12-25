'use client';

import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { cn } from '@/lib/utils';
import { diffKey } from './concurrency';
import { gitStatusColor, gitStatusLetter } from './files-tab';
import { FolderRows, type ChangedFile } from './git-tab';
import { SCROLL_STYLE } from './styles';
import type { DiffEntry } from './use-git-tab';

export interface ChangesGroup {
  /** Null when the list has only one. */
  label: string | null;
  staged: boolean;
  files: ChangedFile[];
}

/** A folder row's arrow (12px) and gap (6px), so file names line up with folder
 *  icons. */
const FOLDER_ICON_LEFT = 18;

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function ChangesIndex({
  groups,
  picked,
  onPick,
}: {
  groups: ChangesGroup[];
  /** The {@link diffKey} of the file last gone to. */
  picked: string | null;
  onPick: (path: string, staged: boolean) => void;
}) {
  return (
    <nav aria-label="Changed files" className={`min-w-0 flex-1 overflow-auto pb-1 ${SCROLL_STYLE}`}>
      {groups.map(({ label, staged, files }) =>
        files.length === 0 ? null : (
          <div key={label ?? ''} className={label === null ? 'pt-1' : undefined}>
            {label !== null && (
              <div className="px-3 py-1.5 font-mono text-[11px] text-muted-foreground">
                {label} · {files.length}
              </div>
            )}
            <FolderRows
              entries={files}
              renderFile={(file, indent) => {
                const key = diffKey(file.path, staged);
                return (
                  <button
                    key={key}
                    type="button"
                    title={file.path}
                    aria-current={key === picked}
                    onClick={() => onPick(file.path, staged)}
                    className={cn(
                      'flex w-full cursor-pointer items-center gap-2 py-1 pr-3 text-left font-mono text-xs',
                      key === picked ? 'bg-foreground/[0.08]' : 'hover:bg-muted/40',
                    )}
                    style={{ paddingLeft: indent + FOLDER_ICON_LEFT }}
                  >
                    <span className="min-w-0 flex-1 truncate">{basename(file.path)}</span>
                    <span className={`w-3 flex-shrink-0 text-center text-[10px] ${gitStatusColor(file.status)}`}>
                      {gitStatusLetter(file.status)}
                    </span>
                  </button>
                );
              }}
            />
          </div>
        ),
      )}
    </nav>
  );
}

export function useGoToChange({
  listRef,
  diffs,
  expanded,
  toggle,
}: {
  listRef: RefObject<HTMLElement | null>;
  diffs: ReadonlyMap<string, DiffEntry>;
  expanded: ReadonlySet<string>;
  toggle: (path: string, staged: boolean) => void;
}): { picked: string | null; goTo: (path: string, staged: boolean) => void } {
  const [target, setTarget] = useState<{ key: string } | null>(null);
  const reached = useRef<{ key: string } | null>(null);
  const loaded = target !== null && diffs.get(target.key)?.loading === false;
  // Again once its diff is in: a file near the end can't reach the top before
  // there is something under it.
  useLayoutEffect(() => {
    if (target === null || reached.current === target) return;
    listRef.current?.querySelector(`[data-change="${CSS.escape(target.key)}"]`)?.scrollIntoView({ block: 'start' });
    if (loaded) reached.current = target;
  }, [listRef, target, loaded]);

  const goTo = (path: string, staged: boolean) => {
    const key = diffKey(path, staged);
    if (!expanded.has(key)) toggle(path, staged);
    setTarget({ key });
  };
  return { picked: target?.key ?? null, goTo };
}
