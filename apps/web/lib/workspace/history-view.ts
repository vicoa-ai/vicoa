import { useCallback, useState } from 'react';
import type { HistoryShow } from '@/lib/session-history';

export interface HistoryView {
  /** Holds while the workspace stays on `workspaceProjectId`; a null
   *  `projectId` is every project. */
  pickedProject: { workspaceProjectId: string | null; projectId: string | null } | null;
  show: HistoryShow;
  agent: { id: string; serverNames: string[] } | null;
  search: string;
}

const DEFAULT_VIEW: HistoryView = { pickedProject: null, show: 'all', agent: null, search: '' };

/** By tab id, outside the component: opening a session from the list unmounts it. */
const views = new Map<string, HistoryView>();
const scrollTops = new Map<string, number>();

export function useHistoryView(tabId: string): [HistoryView, (patch: Partial<HistoryView>) => void] {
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
  return [view, update];
}

export function historyScrollTop(tabId: string): number {
  return scrollTops.get(tabId) ?? 0;
}

export function keepHistoryScrollTop(tabId: string, top: number): void {
  scrollTops.set(tabId, top);
}
