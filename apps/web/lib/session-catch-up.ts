/**
 * What to do about messages sent while a session had no live connection: fetch
 * one page of them, or, when there are more or the fetch fails, start again
 * from the session's newest page.
 */

import type { MessageStore } from '@/lib/message-store';
import type { FetchMessagesResult, MessagesAfter, NewMessageBody } from '@/lib/ws-client';

/** Each attempt starts from a newer page, so more than one is already rare. */
const MAX_ATTEMPTS = 3;

export interface CatchUpOptions {
  store: MessageStore;
  instanceId: string;
  fetchMessages: (after: MessagesAfter | null) => Promise<FetchMessagesResult>;
  /**
   * Takes the missed rows and lets the live ones held back meanwhile through.
   * Called whatever became of the fetch, or the chat would look frozen.
   */
  deliver: (rows: NewMessageBody[]) => void;
  loadNewestPage: () => Promise<void>;
  /** False once a newer connection has started its own catch-up. */
  isCurrent: () => boolean;
}

/**
 * One page of what came after `resumeFrom`, or null when it can't be had. The
 * server starts 30 s early, so in a burst a page can consist of known rows
 * only; those are passed over.
 */
async function fetchMissed(
  fetchMessages: CatchUpOptions['fetchMessages'],
  resumeFrom: string | null,
): Promise<{ rows: NewMessageBody[]; hasMore: boolean } | null> {
  const rows: NewMessageBody[] = [];
  let after: MessagesAfter | null = resumeFrom ? { created_at: resumeFrom, id: null } : null;
  for (;;) {
    const page = await fetchMessages(after).catch(() => null);
    if (!page || page.resync) return null;
    rows.push(...page.rows);
    const last = page.rows.at(-1);
    const isOverlap = !!last?.created_at && !!resumeFrom && last.created_at <= resumeFrom;
    if (!page.has_more || !last || !isOverlap) return { rows, hasMore: page.has_more };
    after = { created_at: last.created_at ?? '', id: last.id };
  }
}

/** Resolves to whether the store now has everything that was missed. */
export async function catchUpSession({
  store,
  instanceId,
  fetchMessages,
  deliver,
  loadNewestPage,
  isCurrent,
}: CatchUpOptions): Promise<boolean> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const resumeFrom = store.resumePoint(instanceId);
    const missed = await fetchMissed(fetchMessages, resumeFrom);
    if (!isCurrent()) return false;
    if (missed && !missed.hasMore) {
      deliver(missed.rows);
      store.closeGap(instanceId);
      return true;
    }
    // Paging through a long absence would cost a round trip per page, so keep
    // this one, load the newest page and catch up from there. If that page has
    // landed meanwhile, these rows no longer join the list.
    const last = missed?.rows.at(-1)?.created_at;
    let reached = resumeFrom;
    if (missed && last && store.resumePoint(instanceId) === resumeFrom) {
      deliver(missed.rows);
      store.advanceGap(instanceId, last);
      reached = last;
    } else {
      deliver([]);
    }
    if (store.resumePoint(instanceId) === reached) await loadNewestPage();
    if (!isCurrent() || store.resumePoint(instanceId) === reached) return false;
  }
  return false;
}
