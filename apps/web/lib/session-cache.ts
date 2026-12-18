/**
 * Keeps the message store's sessions in the client cache: saves the ones that
 * change, and puts a stored one back when it is opened.
 */

import { cacheSaves, clientCache } from '@/lib/client-cache';
import { getMessageStore } from '@/lib/message-store';

const deleted = new Set<string>();

function scheduleSave(instanceId: string): void {
  const snapshot = getMessageStore().getSnapshot(instanceId);
  if (!snapshot?.lastFetchedAt || deleted.has(instanceId)) return;
  // A deleted session still loads, as an empty one.
  if (snapshot.instance?.status === 'DELETED') {
    forgetSession(instanceId);
    return;
  }
  // Someone else's session is theirs to take back, so no copy stays here.
  if (snapshot.instance?.is_owner === false) return;
  cacheSaves.schedule(`session:${instanceId}`, () => {
    const session = getMessageStore().toStored(instanceId);
    if (session && !deleted.has(instanceId)) void clientCache.writeSession(instanceId, session);
  });
}

clientCache.onClear(() => getMessageStore().clear());

export function startSessionCache(): () => void {
  const stop = getMessageStore().onWrite(scheduleSave);
  const flushWhenHidden = () => {
    if (document.visibilityState === 'hidden') cacheSaves.flush();
  };
  document.addEventListener('visibilitychange', flushWhenHidden);
  return () => {
    stop();
    document.removeEventListener('visibilitychange', flushWhenHidden);
  };
}

/** Paint a session from its stored copy, unless it is already loaded. */
export async function restoreSession(instanceId: string): Promise<void> {
  if (getMessageStore().getSnapshot(instanceId)) return;
  const stored = await clientCache.readSession(instanceId);
  if (stored) getMessageStore().restore(instanceId, stored);
}

/** The session is gone from the server: drop its stored copy for good. */
export function forgetSession(instanceId: string): void {
  deleted.add(instanceId);
  void clientCache.deleteSession(instanceId);
}
