'use client';

import { useEffect, useRef } from 'react';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { useMessageStoreEntry } from '@/lib/hooks/use-message-store-entry';

/** Archived (`COMPLETED`) or deleted. */
function isGone(status: string | null | undefined): boolean {
  return status === 'COMPLETED' || status === 'DELETED';
}

/**
 * Closes a chat tab when its session is archived or deleted while the tab is
 * open, from this window or anywhere else (the list and the message store
 * both take status changes off the live connection). Only the change counts:
 * an archived session opened on purpose keeps its tab. So a stored copy's
 * status doesn't count: the session may have been archived since the last visit.
 */
export function ChatGoneWatcher({ instanceId, onGone }: { instanceId: string; onGone: (id: string) => void }) {
  const { recentInstances, isStoredList } = useAgentDashboard();
  const entry = useMessageStoreEntry(instanceId);
  const listed = isStoredList
    ? null
    : (recentInstances.find((row) => row.id === instanceId)?.status ?? null);
  const loaded = entry?.lastFetchedAt ? (entry.instance?.status ?? null) : null;
  const gone = isGone(listed) || isGone(loaded);
  const known = listed !== null || loaded !== null;
  const wasRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (!known) return;
    const was = wasRef.current;
    wasRef.current = gone;
    if (was === false && gone) onGone(instanceId);
  }, [known, gone, instanceId, onGone]);
  return null;
}
