import { useCallback, useLayoutEffect, useState } from 'react';
import type { HistoryShow } from '@/lib/session-history';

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

let asked: Partial<HistoryView> | null = null;
const askListeners = new Set<() => void>();

/** What the History tab shows next: the one on screen, or the one about to open. */
export function askHistoryFor(view: Partial<HistoryView>): void {
  asked = view;
  for (const listener of askListeners) listener();
}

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
  useLayoutEffect(() => {
    const takeAsked = () => {
      if (!asked) return;
      const patch = asked;
      asked = null;
      update({ ...DEFAULT_VIEW, pickedProject: { workspaceProjectId, projectId: null }, ...patch });
    };
    takeAsked();
    askListeners.add(takeAsked);
    return () => {
      askListeners.delete(takeAsked);
    };
  }, [update, workspaceProjectId]);
  return [view, update];
}

export function historyScrollTop(tabId: string): number {
  return scrollTops.get(tabId) ?? 0;
}

export function keepHistoryScrollTop(tabId: string, top: number): void {
  scrollTops.set(tabId, top);
}
