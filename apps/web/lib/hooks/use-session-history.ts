'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import useSWR from 'swr';
import useSWRInfinite from 'swr/infinite';
import { CLOSED_STATUSES } from '@/components/dashboard/session-grouping';
import { getBackendAPI, type SessionHistoryPage } from '@/lib/backend-api';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import {
  historyAgents,
  historyRows,
  type HistoryFilter,
  type HistoryRow,
  type ServerNamesByAgentId,
} from '@/lib/session-history';
import { canShowLocalSessionsOf, listAllImportableSessions, type ImportableSession } from '@/lib/session-import';
import { useImportStates } from '@/lib/session-import-queue';
import { useMachines } from '@/lib/use-machines';

const PAGE_SIZE = 50;
/** Each read makes the machine's daemon go through every agent's folder. */
const LOCAL_FRESH_MS = 60_000;

const NO_PAGES: SessionHistoryPage[] = [];
const NO_SESSIONS: ImportableSession[] = [];

async function sessionsOn(machineIds: string[]): Promise<ImportableSession[]> {
  const answers = await Promise.allSettled(machineIds.map(listAllImportableSessions));
  const failures = answers.flatMap((answer) => (answer.status === 'rejected' ? [answer.reason] : []));
  if (failures.length > 0) console.error("Failed to list a machine's sessions:", ...failures);
  // Thrown, SWR asks again shortly.
  if (failures.length === machineIds.length) throw failures[0];
  return answers.flatMap((answer) => (answer.status === 'fulfilled' ? answer.value : []));
}

function useLocalSessions(): { sessions: ImportableSession[]; isLoading: boolean } {
  const { machines } = useMachines();
  const machineIds = (machines ?? [])
    .filter((machine) => canShowLocalSessionsOf(machine))
    .map((machine) => machine.machine_id)
    .sort();
  const { data, isLoading } = useSWR(
    machineIds.length > 0 ? ['local-sessions', ...machineIds] : null,
    ([, ...ids]) => sessionsOn(ids),
    { dedupingInterval: LOCAL_FRESH_MS, focusThrottleInterval: LOCAL_FRESH_MS, keepPreviousData: true },
  );
  return { sessions: data ?? NO_SESSIONS, isLoading: machines === undefined || isLoading };
}

function useSessionSetVersion(): string {
  const { recentInstances } = useAgentDashboard();
  return useMemo(
    () =>
      recentInstances
        .map(({ id, status }) => `${id}:${CLOSED_STATUSES.has(status)}`)
        .sort()
        .join(),
    [recentInstances],
  );
}

/** The first list waits this long for the machines, so that their sessions don't push
 *  rows away under the pointer. */
const LOCAL_WAIT_MS = 1_500;

interface HistoryList {
  rows: HistoryRow[];
  agents: ServerNamesByAgentId;
  hasMore: boolean;
}

const NOTHING: HistoryList = { rows: [], agents: new Map(), hasMore: false };

export interface SessionHistory extends HistoryList {
  isLoading: boolean;
  firstPageError: unknown;
  retry: () => Promise<void>;
  loadMore: () => void;
}

/** While another filter's list loads, the last one stays. */
export function useSessionHistory(filter: HistoryFilter, agentNames: string[]): SessionHistory {
  const { projectId, show, agent, agentProfileId, search } = filter;
  const fromServer = show !== 'not-imported';
  const { data, error, size, setSize, mutate } = useSWRInfinite(
    (index: number, previous: SessionHistoryPage | null) => {
      if (!fromServer || (index > 0 && !previous?.next_cursor)) return null;
      return [
        'session-history',
        projectId,
        show,
        agent,
        agentProfileId,
        search,
        previous?.next_cursor ?? null,
      ] as const;
    },
    ([, , , , , , cursor]) =>
      getBackendAPI(true).listSessionHistory({
        limit: PAGE_SIZE,
        cursor,
        projectId,
        agentProfileId,
        search,
        agents: agent === null ? [] : agentNames.length > 0 ? agentNames : [agent],
        archivedOnly: show === 'archived',
      }),
    { revalidateOnFocus: true },
  );
  const pages = (fromServer ? data : undefined) ?? NO_PAGES;
  const local = useLocalSessions();
  const imports = useImportStates();
  const [waitedForLocal, setWaitedForLocal] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaitedForLocal(true), LOCAL_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);

  const version = useSessionSetVersion();
  const readVersion = useRef(version);
  useEffect(() => {
    if (readVersion.current === version) return;
    readVersion.current = version;
    void mutate();
  }, [version, mutate]);

  const serverNames = pages[0]?.agents;
  const list = useMemo<HistoryList>(() => {
    const hasMore = pages.length > 0 && pages[pages.length - 1].next_cursor !== null;
    const items = pages.flatMap((page) => page.items);
    return {
      rows: historyRows(items, hasMore, local.sessions, imports, { projectId, show, agent, agentProfileId, search }),
      agents: historyAgents(serverNames ?? [], local.sessions),
      hasMore,
    };
  }, [pages, serverNames, local.sessions, imports, projectId, show, agent, agentProfileId, search]);

  const waitsForServer = fromServer && pages.length === 0;
  const waitsForLocal =
    show !== 'archived' && agentProfileId === null && local.isLoading && (list.rows.length === 0 || !waitedForLocal);
  const ready = !waitsForServer && !waitsForLocal;
  const [shown, setShown] = useState<HistoryList | null>(null);
  if (ready && shown !== list) setShown(list);

  const hasMore = list.hasMore;
  const loadMore = useCallback(() => {
    if (hasMore && size <= pages.length) void setSize(pages.length + 1);
  }, [hasMore, size, pages.length, setSize]);
  const retry = useCallback(async () => {
    await mutate();
  }, [mutate]);

  return {
    ...(ready ? list : (shown ?? NOTHING)),
    isLoading: !ready && shown === null,
    firstPageError: waitsForServer ? error : undefined,
    retry,
    loadMore,
  };
}
