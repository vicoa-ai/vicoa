'use client';

import { useCallback, useSyncExternalStore } from 'react';
import { getMessageStore, type MessageStoreSnapshot } from '@/lib/message-store';

/**
 * One session's entry in the message store (lib/message-store.ts): its
 * messages and instance row, or null before anything is known. A session
 * visited before reads synchronously from cache, so a chat paints at once
 * while its mount revalidates in the background.
 */
export function useMessageStoreEntry(instanceId: string): MessageStoreSnapshot | null {
  return useSyncExternalStore(
    useCallback(
      (onStoreChange: () => void) => getMessageStore().subscribe(instanceId, onStoreChange),
      [instanceId],
    ),
    () => getMessageStore().getSnapshot(instanceId),
    () => null,
  );
}
