/**
 * Instance-keyed message cache for the chat page — perf-ladder steps 2–3 of
 * `plans/todos/desktop-app.md` ("Session switching must feel instant"):
 * a store owns the messages, the page paints whatever the store already has,
 * then revalidates in the background.
 *
 * Module-level singleton with the same lifetime pattern as `getWsClient()` —
 * it lives above the route, so navigating between sessions keeps every
 * already-loaded conversation in memory and switching back repaints without
 * a network round-trip.
 *
 * The store is transport-agnostic: callers push rows in (REST hydrate, WS
 * live frames / catch-up, pagination); it never fetches, never imports
 * runtime config, and never branches on desktop vs web.
 *
 * Merge rules (the parent plan's "optimistic render must dedupe" section):
 * - The backend is authoritative. `hydrateFromDetail` replaces the
 *   `created_at` span its page covers; on an id conflict the fetched copy
 *   wins over anything applied earlier.
 * - Optimistic user messages are explicitly flagged and survive hydrates —
 *   they leave only via `removeMessage` (the page swaps them out when the
 *   real echo arrives, or on send failure).
 * - Already-paginated older history (before the hydrate span) and live rows
 *   newer than it are preserved, so a background refresh of the newest page
 *   never truncates the list.
 * - The list never has a hole in the middle. Rows that may be missing a
 *   successor are marked (`markGap`), and a hydrate keeps the older rows only
 *   when its page overlaps the ones known to be complete; otherwise they go,
 *   and scrolling up loads them from the backend again.
 *
 * The append-tracker in `ws-protocol.ts` implements the same first-write-wins
 * id rule but hides its seen-set, and the store needs non-mutating `has`
 * lookups (`hasMessage`) plus removal — so entries carry a plain id Set;
 * `latestTimestamp` is reused for the watermark.
 */

import type { AgentInstanceDetail, MessageResponse } from '@/lib/backend-api';
import { latestTimestamp, type EntityRow } from '@/lib/ws-protocol';

/**
 * `latestTimestamp` over message rows. `MessageResponse` is an interface, so
 * it lacks the index signature `EntityRow` asks for, but the fields actually
 * read (`id`, `created_at: string`) are present — the cast is structural only.
 * Rows without a timestamp are skipped (an empty string must not become the
 * watermark: a catch-up "after ''" would refetch the whole history).
 */
function newestCreatedAt(
  current: string | null,
  rows: MessageResponse[],
): string | null {
  const stamped = rows.filter((m) => m.created_at);
  return latestTimestamp(current, stamped as unknown as EntityRow[], 'created_at');
}

function laterOf(a: string, b: string): string {
  return a > b ? a : b;
}

/** Immutable per-instance snapshot, `useSyncExternalStore`-compatible: the
 *  reference only changes when a write lands for that instance. */
export interface MessageStoreSnapshot {
  /**
   * Instance metadata from the last authoritative fetch. Its embedded
   * `messages` array is emptied on hydrate — the canonical, ordered list is
   * the `messages` field below.
   */
  instance: AgentInstanceDetail | null;
  /** Ordered by `created_at`; optimistic entries ride at their insert spot. */
  messages: MessageResponse[];
  /**
   * `created_at` of the newest non-optimistic message — the WS catch-up
   * watermark. Optimistic rows carry client-clock timestamps and must never
   * advance it, or a fast client clock would skip real rows on reconnect.
   */
  watermark: string | null;
  /** Whether older history likely exists before `messages[0]`. */
  hasOlder: boolean;
  /** Epoch ms of the last `hydrateFromDetail`; 0 before the first one, also
   *  for a session painted from its stored copy and not yet refreshed. */
  lastFetchedAt: number;
}

interface Entry {
  snapshot: MessageStoreSnapshot;
  /** Ids of every message currently in `snapshot.messages`. */
  ids: Set<string>;
  /** Subset of `ids` flagged optimistic (pending sends, page-generated ids). */
  optimisticIds: Set<string>;
  /**
   * `message-update` metadata patches that arrived before their row. Unlike
   * `new-message`, updates bypass the WS ordering buffer, so a fast
   * queued→consumed/cancelled patch can race ahead of the `new-message` that
   * creates its row. Stashed here and applied by `appendOrMerge` when the row
   * lands, so the patch is never lost (which would leave the message stuck at
   * its original `queued` status).
   */
  pendingMetadata: Map<string, Record<string, unknown> | null>;
  /**
   * `created_at` up to which the rows are known to be complete: rows sent
   * after it may be missing. Null when nothing is missing, empty when no row
   * can be vouched for.
   */
  gapAfter: string | null;
  /** LRU clock value of the last touch (write or subscribe). */
  touch: number;
}

/** A session as it is kept outside the store: complete, server-sent rows. */
export interface StoredSession {
  instance: AgentInstanceDetail;
  messages: MessageResponse[];
  hasOlder: boolean;
}

export interface HydrateOptions {
  /**
   * Caller's page-size heuristic: whether history likely continues past the
   * oldest fetched row. Ignored when deeper already-paginated history is
   * being preserved (the fetched page's bottom is then not the list's bottom).
   */
  hasOlder?: boolean;
}

const MAX_ENTRIES = 20;

const MAX_BACKGROUND_MESSAGES = 1000;

const EMPTY_SNAPSHOT: MessageStoreSnapshot = {
  instance: null,
  messages: [],
  watermark: null,
  hasOlder: false,
  lastFetchedAt: 0,
};

export class MessageStore {
  private entries = new Map<string, Entry>();
  /** Kept outside `entries` so subscribing never materializes an entry —
   *  `getSnapshot` must stay `null` (stable) until the first write. */
  private subscribers = new Map<string, Set<() => void>>();
  private writeListeners = new Set<(instanceId: string) => void>();
  private streamingViews = new Map<string, number>();
  private clock = 0;

  /** Current snapshot, or null if this instance has never been written. */
  getSnapshot(instanceId: string): MessageStoreSnapshot | null {
    return this.entries.get(instanceId)?.snapshot ?? null;
  }

  /** Non-mutating id lookup (optimistic rows included). */
  hasMessage(instanceId: string, messageId: string): boolean {
    return this.entries.get(instanceId)?.ids.has(messageId) ?? false;
  }

  subscribe(instanceId: string, callback: () => void): () => void {
    let set = this.subscribers.get(instanceId);
    if (!set) {
      set = new Set();
      this.subscribers.set(instanceId, set);
    }
    set.add(callback);
    const entry = this.entries.get(instanceId);
    if (entry) entry.touch = ++this.clock;
    return () => {
      set.delete(callback);
      if (set.size === 0) this.subscribers.delete(instanceId);
    };
  }

  onWrite(listener: (instanceId: string) => void): () => void {
    this.writeListeners.add(listener);
    return () => this.writeListeners.delete(listener);
  }

  /**
   * Seed a session from its stored copy, for painting before the first fetch.
   * Anything already loaded is newer and wins. The copy is complete up to its
   * last row; whatever was sent since is a gap until the server answers.
   */
  restore(instanceId: string, stored: StoredSession): void {
    if (this.entries.get(instanceId)) return;
    const watermark = newestCreatedAt(null, stored.messages);
    this.entries.set(instanceId, {
      snapshot: {
        instance: { ...stored.instance, messages: [] },
        messages: stored.messages,
        watermark,
        hasOlder: stored.hasOlder,
        lastFetchedAt: 0,
      },
      ids: new Set(stored.messages.map((m) => m.id)),
      optimisticIds: new Set(),
      pendingMetadata: new Map(),
      gapAfter: watermark ?? '',
      touch: ++this.clock,
    });
    this.evictIfNeeded();
    this.notify(instanceId);
  }

  /** The session as it may be stored, or null until the server has sent it. */
  toStored(instanceId: string): StoredSession | null {
    const entry = this.entries.get(instanceId);
    if (!entry?.snapshot.instance || entry.snapshot.lastFetchedAt === 0) return null;
    return {
      instance: entry.snapshot.instance,
      messages: entry.snapshot.messages.filter(
        (m) => m.created_at && !entry.optimisticIds.has(m.id) && this.isComplete(entry, m),
      ),
      hasOlder: entry.snapshot.hasOlder,
    };
  }

  clear(): void {
    const ids = [...this.entries.keys()];
    this.entries.clear();
    for (const id of ids) this.notifySubscribers(id);
  }

  /** A view streams this session itself until the returned function is called. */
  attach(instanceId: string): () => void {
    this.streamingViews.set(instanceId, (this.streamingViews.get(instanceId) ?? 0) + 1);
    return () => {
      const views = (this.streamingViews.get(instanceId) ?? 0) - 1;
      if (views > 0) this.streamingViews.set(instanceId, views);
      else this.streamingViews.delete(instanceId);
    };
  }

  /**
   * A live message for a session no view is streaming. Skipped when the copy
   * has a gap, since appending past it would hide the missing rows.
   */
  appendBackground(instanceId: string, msg: MessageResponse): void {
    const entry = this.entries.get(instanceId);
    if (!entry?.snapshot.instance || this.streamingViews.has(instanceId) || entry.gapAfter !== null) {
      return;
    }
    const overflow = entry.snapshot.messages.length + 1 - MAX_BACKGROUND_MESSAGES;
    if (overflow > 0) {
      const dropped = entry.snapshot.messages.slice(0, overflow);
      for (const row of dropped) {
        entry.ids.delete(row.id);
        entry.optimisticIds.delete(row.id);
      }
      entry.snapshot = {
        ...entry.snapshot,
        messages: entry.snapshot.messages.slice(overflow),
        hasOlder: true,
      };
    }
    this.appendOrMerge(instanceId, [msg]);
  }

  patchMetadataBackground(
    instanceId: string,
    id: string,
    metadata: Record<string, unknown> | null,
  ): void {
    if (!this.streamingViews.has(instanceId)) this.patchMetadata(instanceId, id, metadata);
  }

  /** Where a catch-up has to start: everything up to here is loaded. */
  resumePoint(instanceId: string): string | null {
    const entry = this.entries.get(instanceId);
    return (entry?.gapAfter ?? entry?.snapshot.watermark) || null;
  }

  /**
   * Rows may be missing from here on: after the newest one loaded, unless an
   * earlier gap is still open.
   */
  markGap(instanceId: string): void {
    const entry = this.entries.get(instanceId);
    if (entry) entry.gapAfter ??= entry.snapshot.watermark ?? '';
  }

  /** Rows up to `through` were loaded; the ones after it may still be missing. */
  advanceGap(instanceId: string, through: string): void {
    const entry = this.entries.get(instanceId);
    if (entry && entry.gapAfter !== null) entry.gapAfter = laterOf(entry.gapAfter, through);
  }

  /** A catch-up from `resumePoint` has delivered everything since. */
  closeGap(instanceId: string): void {
    const entry = this.entries.get(instanceId);
    if (entry) entry.gapAfter = null;
  }

  /** The socket was down: sessions without a stream of their own missed rows. */
  markBackgroundGaps(): void {
    for (const id of this.entries.keys()) {
      if (!this.streamingViews.has(id)) this.markGap(id);
    }
  }

  /**
   * Authoritative refresh from `GET /agent-instances/{id}` (newest page).
   * Replaces the span the fetched page covers; preserves the paginated
   * prefix older than it (when the two overlap), live rows newer than it, and
   * optimistic rows.
   */
  hydrateFromDetail(
    instanceId: string,
    detail: AgentInstanceDetail,
    options: HydrateOptions = {},
  ): void {
    const prior = this.entries.get(instanceId);
    const fetched = detail.messages ?? [];
    const fetchedIds = new Set(fetched.map((m) => m.id));
    const oldestAt = fetched[0]?.created_at ?? null;
    const newestAt = fetched.at(-1)?.created_at ?? null;

    const prefix: MessageResponse[] = [];
    const tail: MessageResponse[] = [];
    const overlaps =
      prior?.snapshot.messages.some(
        (m) => fetchedIds.has(m.id) && this.isComplete(prior, m),
      ) ?? false;
    if (prior) {
      for (const m of prior.snapshot.messages) {
        if (fetchedIds.has(m.id)) continue; // backend copy wins on id conflict
        if (prior.optimisticIds.has(m.id)) {
          tail.push(m); // pending send — survives until reconciled/removed
        } else if (oldestAt !== null && m.created_at < oldestAt) {
          if (overlaps && this.isComplete(prior, m)) prefix.push(m);
        } else if (newestAt !== null && m.created_at > newestAt) {
          tail.push(m); // live row that arrived during the fetch flight
        }
        // else: inside the authoritative span but absent from it → dropped.
      }
    }

    const messages = [...prefix, ...fetched, ...tail];
    const ids = new Set(messages.map((m) => m.id));
    const optimisticIds = new Set(
      [...(prior?.optimisticIds ?? [])].filter((id) => ids.has(id)),
    );
    // Carry over patches still waiting on rows this fetch didn't include; rows
    // it did include already hold their authoritative metadata, so drop those.
    const pendingMetadata = new Map(
      [...(prior?.pendingMetadata ?? [])].filter(([id]) => !ids.has(id)),
    );
    const entry: Entry = {
      snapshot: {
        instance: { ...detail, messages: [] },
        messages,
        watermark: newestCreatedAt(
          null,
          messages.filter((m) => !optimisticIds.has(m.id)),
        ),
        // With a preserved prefix the fetched page's bottom is not the list's
        // bottom — whether more history exists is unchanged by this refresh.
        hasOlder:
          prefix.length > 0
            ? (prior?.snapshot.hasOlder ?? false)
            : (options.hasOlder ?? false),
        lastFetchedAt: Date.now(),
      },
      ids,
      optimisticIds,
      pendingMetadata,
      // The page is complete up to its own last row, not up to now: only a
      // catch-up from there can say nothing came in since it was read.
      gapAfter: prior && prior.gapAfter === null ? null : laterOf(prior?.gapAfter ?? '', newestAt ?? ''),
      touch: ++this.clock,
    };
    this.entries.set(instanceId, entry);
    this.evictIfNeeded();
    this.notify(instanceId);
  }

  /**
   * Merge live / catch-up rows: id-dedup (first write wins — an id conflict
   * with an existing row means duplicate delivery), inserted in `created_at`
   * order. Rows without a `created_at` append at the end. Creates the entry
   * if the instance has never been hydrated (metadata stays null until it is).
   */
  appendOrMerge(instanceId: string, msgs: MessageResponse[]): void {
    const entry = this.entries.get(instanceId) ?? this.createEmptyEntry(instanceId);
    const fresh = msgs.filter((m) => !entry.ids.has(m.id));
    if (fresh.length === 0) return;

    const messages = [...entry.snapshot.messages];
    for (const raw of fresh) {
      // Fold in any metadata patch that raced ahead of this row (see
      // `pendingMetadata`), so the row lands with its latest status instead of
      // the stale one its `new-message` carried.
      const pending = entry.pendingMetadata.get(raw.id);
      const msg = pending !== undefined ? { ...raw, message_metadata: pending } : raw;
      if (pending !== undefined) entry.pendingMetadata.delete(raw.id);
      messages.splice(this.insertionIndex(messages, msg), 0, msg);
      entry.ids.add(msg.id);
    }
    entry.snapshot = {
      ...entry.snapshot,
      messages,
      watermark: newestCreatedAt(entry.snapshot.watermark, fresh),
    };
    entry.touch = ++this.clock;
    this.notify(instanceId);
  }

  /**
   * Append a page-generated optimistic user message. Flagged so hydrates
   * preserve it and the watermark ignores its client-clock timestamp.
   */
  appendOptimistic(instanceId: string, msg: MessageResponse): void {
    const entry = this.entries.get(instanceId) ?? this.createEmptyEntry(instanceId);
    if (entry.ids.has(msg.id)) return;
    const messages = [...entry.snapshot.messages];
    messages.splice(this.insertionIndex(messages, msg), 0, msg);
    entry.ids.add(msg.id);
    entry.optimisticIds.add(msg.id);
    entry.snapshot = { ...entry.snapshot, messages };
    entry.touch = ++this.clock;
    this.notify(instanceId);
  }

  /**
   * Older-history pagination: prepend the rows fetched before
   * `beforeMessageId`. When the whole page was already known, history is
   * exhausted regardless of the caller's page-size heuristic. No-op before the
   * first hydrate, and when the list no longer starts at that message: the
   * page would not join on.
   */
  prependOlder(
    instanceId: string,
    beforeMessageId: string,
    msgs: MessageResponse[],
    hasMore: boolean,
  ): void {
    const entry = this.entries.get(instanceId);
    const oldest = entry?.snapshot.messages.find((m) => !entry.optimisticIds.has(m.id));
    if (!entry || oldest?.id !== beforeMessageId) return;
    const fresh = msgs.filter((m) => !entry.ids.has(m.id));
    if (fresh.length === 0) {
      if (entry.snapshot.hasOlder) {
        entry.snapshot = { ...entry.snapshot, hasOlder: false };
        entry.touch = ++this.clock;
        this.notify(instanceId);
      }
      return;
    }
    for (const m of fresh) entry.ids.add(m.id);
    entry.snapshot = {
      ...entry.snapshot,
      messages: [...fresh, ...entry.snapshot.messages],
      hasOlder: hasMore,
    };
    entry.touch = ++this.clock;
    this.notify(instanceId);
  }

  /** Shallow-merge instance metadata (status, pinned_at, name, …). No-op
   *  until the first hydrate has provided the base object. */
  patchInstance(
    instanceId: string,
    patch: Partial<Omit<AgentInstanceDetail, 'messages'>>,
  ): void {
    const entry = this.entries.get(instanceId);
    if (!entry?.snapshot.instance) return;
    entry.snapshot = {
      ...entry.snapshot,
      instance: { ...entry.snapshot.instance, ...patch },
    };
    entry.touch = ++this.clock;
    this.notify(instanceId);
  }

  /**
   * Patch an existing message's `message_metadata` in place (WS
   * `message-update`, §2.4) — powers the queued/consumed/cancelled
   * indicators and (later) sub-agent grouping. Replaces only that field on
   * that row; does not reorder the list or touch any other message. No-op
   * if the id isn't present (not yet hydrated / already evicted).
   */
  patchMetadata(
    instanceId: string,
    id: string,
    metadata: Record<string, unknown> | null,
  ): void {
    const entry = this.entries.get(instanceId);
    if (!entry) return;
    if (!entry.ids.has(id)) {
      // Row not delivered yet — its `new-message` is still in the WS ordering
      // buffer. Stash the patch; `appendOrMerge` applies it on insert so the
      // update isn't lost.
      entry.pendingMetadata.set(id, metadata);
      return;
    }
    const index = entry.snapshot.messages.findIndex((m) => m.id === id);
    if (index === -1) return;
    const messages = [...entry.snapshot.messages];
    messages[index] = { ...messages[index], message_metadata: metadata };
    entry.snapshot = { ...entry.snapshot, messages };
    entry.touch = ++this.clock;
    this.notify(instanceId);
  }

  /** Remove a message by id (used to retire optimistic rows). */
  removeMessage(instanceId: string, messageId: string): void {
    const entry = this.entries.get(instanceId);
    if (!entry?.ids.has(messageId)) return;
    entry.ids.delete(messageId);
    entry.optimisticIds.delete(messageId);
    entry.snapshot = {
      ...entry.snapshot,
      messages: entry.snapshot.messages.filter((m) => m.id !== messageId),
    };
    entry.touch = ++this.clock;
    this.notify(instanceId);
  }

  private createEmptyEntry(instanceId: string): Entry {
    const entry: Entry = {
      snapshot: { ...EMPTY_SNAPSHOT },
      ids: new Set(),
      optimisticIds: new Set(),
      pendingMetadata: new Map(),
      gapAfter: null,
      touch: ++this.clock,
    };
    this.entries.set(instanceId, entry);
    this.evictIfNeeded();
    return entry;
  }

  private isComplete(entry: Entry, msg: MessageResponse): boolean {
    return entry.gapAfter === null || msg.created_at <= entry.gapAfter;
  }

  /** Sorted-insert position: after every row with `created_at` <= the new
   *  row's (stable for ties). Missing timestamps sort to the end. */
  private insertionIndex(messages: MessageResponse[], msg: MessageResponse): number {
    if (!msg.created_at) return messages.length;
    let i = messages.length;
    while (i > 0) {
      const at = messages[i - 1].created_at;
      if (!at || at <= msg.created_at) break;
      i -= 1;
    }
    return i;
  }

  /** Bound memory: keep at most MAX_ENTRIES, evicting the least-recently
   *  touched entries that have no subscribers (never the mounted session). */
  private evictIfNeeded(): void {
    while (this.entries.size > MAX_ENTRIES) {
      let victim: string | null = null;
      let oldest = Infinity;
      for (const [id, entry] of this.entries) {
        if (this.subscribers.has(id)) continue;
        if (entry.touch < oldest) {
          oldest = entry.touch;
          victim = id;
        }
      }
      if (victim === null) return; // everything over cap is subscribed
      this.entries.delete(victim);
    }
  }

  private notify(instanceId: string): void {
    this.notifySubscribers(instanceId);
    for (const listener of [...this.writeListeners]) listener(instanceId);
  }

  private notifySubscribers(instanceId: string): void {
    const set = this.subscribers.get(instanceId);
    if (!set) return;
    for (const callback of [...set]) callback();
  }
}

let sharedStore: MessageStore | null = null;

/** Shared store instance (plain module singleton, like `getWsClient()`). */
export function getMessageStore(): MessageStore {
  if (!sharedStore) sharedStore = new MessageStore();
  return sharedStore;
}
