'use client';

import type { MouseEvent, ReactNode } from 'react';
import { INLINE_LINK_CLASS } from '@/components/dashboard/inline-ref';
import { useInLink } from '@/components/dashboard/local-path-link';
import { opensInTab } from '@/lib/browser/link-click';
import { isMacPlatform } from '@/lib/desktop-shortcuts';
import { linkTarget } from '@/lib/link-target-pref';
import { isTextSelectionClick } from '@/lib/text-selection';
import { useWorkspaceLinks } from '@/lib/workspace/links-context';

/**
 * Stays selectable text: `draggable={false}` stops a drag on a URL from becoming
 * a link drag-and-drop, and a drag that ends on the link it started on must not
 * also open it.
 */
export function WebLink({ href, children }: { href: string; children: ReactNode }) {
  const links = useWorkspaceLinks();
  const onClick = (event: MouseEvent) => {
    if (isTextSelectionClick(event)) {
      event.preventDefault();
      return;
    }
    if (!links?.openWebPage || !opensInTab(event, href, linkTarget(), isMacPlatform())) return;
    event.preventDefault();
    links.openWebPage(href);
  };
  return (
    <a
      href={href}
      className={INLINE_LINK_CLASS}
      target="_blank"
      rel="noopener noreferrer"
      draggable={false}
      onClick={onClick}
    >
      {children}
    </a>
  );
}

export function LocalPageCode({ url, children }: { url: string; children: ReactNode }) {
  const links = useWorkspaceLinks();
  const inLink = useInLink();
  return links?.openWebPage && !inLink ? <WebLink href={url}>{children}</WebLink> : <>{children}</>;
}
