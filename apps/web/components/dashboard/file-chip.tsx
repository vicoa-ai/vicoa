'use client';

import { Folder } from 'lucide-react';

import { INLINE_REF_ICON_SLOT, INLINE_REF_UNDERLINE, MentionSpan } from '@/components/dashboard/inline-ref';
import { FileTypeIcon } from '@/components/files-git-panel/file-type-icon';
import { cn } from '@/lib/utils';

function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return cut < 0 ? trimmed || path : trimmed.slice(cut + 1);
}

/**
 * A path drawn as part of a line of text: the file-type icon and the name
 * alone. `link` is one that opens (the reference colour, with the underline
 * its `group/ref` shows on hover); `plain` is one that doesn't. With
 * `dragText`, it drags onto a composer as that text.
 */
export function FileRefLabel({
  path,
  dir,
  tone = 'link',
  dragText,
}: {
  path: string;
  dir: boolean;
  tone?: 'link' | 'plain';
  dragText?: string;
}) {
  const name = baseName(path);
  const icon = dir ? (
    <Folder className="block size-3.5 text-muted-foreground" />
  ) : (
    <FileTypeIcon fileName={name} size={14} className="align-top" />
  );
  return (
    <MentionSpan dragText={dragText} className={tone === 'link' ? 'text-reference' : 'text-foreground'}>
      <span className={INLINE_REF_ICON_SLOT}>{icon}</span>
      <span className={cn('whitespace-nowrap', tone === 'link' && INLINE_REF_UNDERLINE)}>{name}</span>
    </MentionSpan>
  );
}
