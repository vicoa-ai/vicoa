/** Outside React, so a send finishes when the user moves on to another tab. */

import { useSyncExternalStore } from 'react';

import { getInstanceDetail, postInstanceMessage } from '@/lib/agent-instance-api';
import { uploadAttachment } from '@/lib/attachment-upload';
import { getBackendAPI, type AgentInstanceDetail, type MessageResponse } from '@/lib/backend-api';
import { trackFirstMessageSent } from '@/lib/desktop-telemetry';
import { saveDraftForUnopenedChat } from '@/lib/message-draft';
import { getMessageStore } from '@/lib/message-store';
import { DaemonError, importKey, type ImportItem } from '@/lib/session-import';
import { importNow } from '@/lib/session-import-queue';
import { isClosedByDesign } from '@/lib/session-liveness';
import { isWithinResumeGrace, resumeSession, type ResumableInstance } from '@/lib/session-resume';
import { toast } from '@/lib/toast';

export interface FirstSend {
  message: string;
  /** Not uploaded yet: an upload needs the session. */
  files: File[];
  taskIds: string[];
}

export async function resumeForSentMessage(instance: ResumableInstance): Promise<boolean> {
  try {
    await resumeSession(instance);
    return true;
  } catch (err) {
    console.error('Failed to resume session after send:', err);
    const reason = err instanceof Error ? err.message.trim().replace(/\.$/, '') : '';
    toast.error("Couldn't resume the session", {
      description: `${reason ? `${reason}. ` : ''}Your message is saved. Resume the session from its menu to deliver it.`,
    });
    return false;
  }
}

let sending: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

export function setFirstSending(key: string, on: boolean): void {
  const next = new Set(sending);
  if (on) next.add(key);
  else next.delete(key);
  sending = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useIsFirstSending(key: string): boolean {
  return useSyncExternalStore(subscribe, () => sending.has(key), () => false);
}

const awaitingReply = new Set<string>();

/** The session itself reads closed until its agent is up. */
export function isAwaitingFirstReply(instanceId: string): boolean {
  return (
    awaitingReply.has(instanceId) &&
    isWithinResumeGrace(instanceId) &&
    isClosedByDesign(getMessageStore().getSnapshot(instanceId)?.instance?.status)
  );
}

export async function postFirstMessage(instanceId: string, { message, files, taskIds }: FirstSend): Promise<void> {
  const uploaded = await Promise.all(files.map((file) => uploadAttachment(instanceId, file)));
  await postInstanceMessage(instanceId, message, uploaded.map(({ id }) => id));
  trackFirstMessageSent();
  if (taskIds.length > 0) {
    void getBackendAPI(true)
      .recordReferences(instanceId, taskIds)
      .catch((err: unknown) => console.error('Failed to record referenced tasks:', err));
  }
}

const NEWEST_MESSAGES = 200;

/** A chat loaded this way opens with its messages, not with a skeleton. */
export async function loadChat(instanceId: string): Promise<AgentInstanceDetail> {
  const detail = await getInstanceDetail(instanceId, { messageLimit: NEWEST_MESSAGES });
  getMessageStore().hydrateFromDetail(instanceId, detail, {
    hasOlder: detail.messages.length >= NEWEST_MESSAGES,
  });
  return detail;
}

/** A first message as the chat draws it before the server has it. */
export function sentMessage(content: string): MessageResponse {
  return {
    id: 'optimistic-first',
    content,
    sender_type: 'user',
    created_at: new Date().toISOString(),
    requires_user_input: false,
  };
}

const isUserMessage = ({ sender_type }: MessageResponse) => ['user', 'human'].includes(sender_type.toLowerCase());

/** What was last sent in a chat that is loaded. */
export function lastSentIn(instanceId: string): MessageResponse | null {
  return getMessageStore().getSnapshot(instanceId)?.messages.findLast(isUserMessage) ?? null;
}

/** Shows a first message in its chat until the server's copy of it is there. */
export function showUntilStored(instanceId: string, sent: MessageResponse): void {
  const store = getMessageStore();
  const isStored = () =>
    store.getSnapshot(instanceId)?.messages.some((m) => isUserMessage(m) && !m.id.startsWith('optimistic-'));
  if (isStored()) return;
  const newest = store.getSnapshot(instanceId)?.messages.at(-1)?.created_at ?? '';
  store.appendOptimistic(instanceId, {
    ...sent,
    created_at: newest > sent.created_at ? newest : sent.created_at,
  });
  const stop = store.subscribe(instanceId, () => {
    if (!isStored()) return;
    stop();
    store.removeMessage(instanceId, sent.id);
  });
}

export async function importAndSend(item: ImportItem, send: FirstSend): Promise<string | null> {
  setFirstSending(importKey(item), true);
  try {
    const instanceId = await importNow(item, 'history');
    try {
      await postFirstMessage(instanceId, send);
      const detail = await loadChat(instanceId);
      if (await resumeForSentMessage(detail)) awaitingReply.add(instanceId);
    } catch (err) {
      console.error('Failed to send message:', err);
      saveDraftForUnopenedChat(instanceId, send.message);
      toast.error("Couldn't send message");
    }
    return instanceId;
  } catch (err) {
    console.error('Failed to import session:', err);
    toast.error("Couldn't import the session", {
      description: err instanceof DaemonError ? err.message : undefined,
    });
    return null;
  } finally {
    setFirstSending(importKey(item), false);
  }
}
