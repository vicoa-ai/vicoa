import { useCallback, useState } from 'react';
import type { HistoryShow } from '@/lib/session-history';
import { tabRequest } from '@/lib/workspace/tab-request';

/** One of the coding agents, or one of the user's own. */
export type HistoryAgent = { id: string; serverNames: string[] } | { profileId: string };

export interface HistoryView {
  /** Holds while the workspace stays on `workspaceProjectId`; a null
   *  `projectId` is every project. */
  pickedProject: { workspaceProjectId: string | null; projectId: string | null } | null;
  show: HistoryShow;
  agent: HistoryAgent | null;
  search: string;
}

const DEFAULT_VIEW: HistoryView = { pickedProject: null, show: 'all', agent: null, search: '' };

/** By tab id, outside the component: opening a session from the list unmounts it. */
const views = new Map<string, HistoryView>();
const scrollTops = new Map<string, number>();

const { ask, useTake } = tabRequest<Partial<HistoryView>>();

/** What the History tab shows next: the one on screen, or the one about to open. */
export const askHistoryFor: (view: Partial<HistoryView>) => void = ask;

export function useHistoryView(
  tabId: string,
  workspaceProjectId: string | null,
): [HistoryView, (patch: Partial<HistoryView>) => void] {
  const [view, setView] = useState(() => views.get(tabId) ?? DEFAULT_VIEW);
  const update = useCallback(
    (patch: Partial<HistoryView>) => {
      const next = { ...(views.get(tabId) ?? DEFAULT_VIEW), ...patch };
      views.set(tabId, next);
      scrollTops.delete(tabId);
      setView(next);
    },
    [tabId],
  );
  useTake(
    useCallback(
      (asked: Partial<HistoryView>) =>
        update({ ...DEFAULT_VIEW, pickedProject: { workspaceProjectId, projectId: null }, ...asked }),
      [update, workspaceProjectId],
    ),
  );
  return [view, update];
}

export function historyScrollTop(tabId: string): number {
  return scrollTops.get(tabId) ?? 0;
}

export function keepHistoryScrollTop(tabId: string, top: number): void {
  scrollTops.set(tabId, top);
}
