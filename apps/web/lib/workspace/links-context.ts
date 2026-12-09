'use client';

import { createContext, useContext, type MouseEvent } from 'react';
import type { ReferenceKind } from '@/lib/backend-api';

/**
 * How a link inside a workspace tab opens beside it instead of navigating
 * away. Provided per tab by the workspace shell; absent everywhere else (the
 * classic session page, the Tasks page), where links keep navigating.
 */
export interface WorkspaceLinks {
  /** Open a `#` reference (task, automation, session) beside the tab the
   *  click came from. False when it should go to its page as before. */
  openReference: (kind: ReferenceKind, id: string) => boolean;
}

const WorkspaceLinksContext = createContext<WorkspaceLinks | null>(null);

export const WorkspaceLinksProvider = WorkspaceLinksContext.Provider;

export function useWorkspaceLinks(): WorkspaceLinks | null {
  return useContext(WorkspaceLinksContext);
}

/** A plain left click. ⌘/Ctrl/Shift/Alt and middle clicks keep the link's
 *  own behaviour (a new tab or window, a download). */
export function isPlainClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}
