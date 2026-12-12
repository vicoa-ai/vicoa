'use client';

import { Folder } from 'lucide-react';

import { CHIP_FRAME } from '@/components/dashboard/chip-frame';
import { FileTypeIcon } from '@/components/files-git-panel/file-type-icon';
import { cn } from '@/lib/utils';

function splitPath(path: string): { parent: string; name: string } {
  const trimmed = path.replace(/[\\/]+$/, '');
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return cut < 0 ? { parent: '', name: trimmed || path } : { parent: trimmed.slice(0, cut + 1), name: trimmed.slice(cut + 1) };
}

export function fileChipName(path: string): string {
  return splitPath(path).name;
}

export function FileChip({
  path,
  dir,
  line,
  showParent = false,
  title,
  className,
}: {
  /** As written, without a trailing separator. */
  path: string;
  dir: boolean;
  line?: number;
  /** Show the folders above the name too, dimmed. */
  showParent?: boolean;
  /** Defaults to the full path. */
  title?: string;
  className?: string;
}) {
  const { parent, name } = splitPath(path);
  return (
    <span className={cn(CHIP_FRAME, className)} title={title ?? (dir ? `${path}/` : path)}>
      {dir ? (
        <Folder className="size-3.5 shrink-0 self-center text-muted-foreground" />
      ) : (
        <FileTypeIcon fileName={name} size={14} className="self-center" />
      )}
      <span className="flex min-w-0 items-baseline">
        {showParent && parent && <span className="min-w-0 truncate text-muted-foreground">{parent}</span>}
        <span className={cn('truncate', showParent && parent && 'shrink-0')}>
          {name}
          {line ? <span className="text-muted-foreground">:{line}</span> : null}
        </span>
      </span>
    </span>
  );
}
