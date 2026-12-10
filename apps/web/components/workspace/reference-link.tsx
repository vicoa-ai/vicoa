'use client';

import Link from 'next/link';
import type { ComponentProps } from 'react';
import type { ReferenceKind } from '@/lib/backend-api';
import { referenceHref } from '@/lib/reference-links';
import { isPlainClick, useWorkspaceLinks } from '@/lib/workspace/links-context';

type ReferenceLinkProps = Omit<ComponentProps<typeof Link>, 'href'> & {
  kind: ReferenceKind;
  id: string;
  /** Called after a click opened the item beside instead of navigating (a
   *  menu holding the link closes itself, say). */
  onOpenedBeside?: () => void;
};

/**
 * A link to a task, automation or session page. Inside a workspace a plain
 * click opens it beside the tab instead; the href stays real, so ⌘-click,
 * middle click and "Copy link" behave as any link does.
 */
export function ReferenceLink({ kind, id, onOpenedBeside, onClick, ...rest }: ReferenceLinkProps) {
  const links = useWorkspaceLinks();
  return (
    <Link
      {...rest}
      href={referenceHref(kind, id)}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented || !links || !isPlainClick(event)) return;
        if (links.openReference(kind, id)) {
          event.preventDefault();
          onOpenedBeside?.();
        }
      }}
    />
  );
}
