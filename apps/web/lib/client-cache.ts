/**
 * What this browser has already loaded, kept in IndexedDB so a reload can paint
 * it at once and refresh behind it. The backend stays the only record: a read
 * may find nothing, a write may be lost, and callers carry on without it.
 *
 * It holds one account at a time, and a page stays with the account it started
 * under: when another tab signs in as someone else, `onAccountChange` is called.
 */

import { readSessionUserId } from '@/lib/auth/browser-token';
import type { StoredSession } from '@/lib/message-store';
import { getCloudApiBase, isDesktopLocal } from '@/lib/runtime-config';
import { SaveQueue } from '@/lib/save-queue';

const DB_NAME = 'vicoa-client-cache';
const DB_VERSION = 1;

/** Raise when a stored shape changes incompatibly; older copies are discarded. */
const FORMAT = 1;

export const MAX_STORED_SESSIONS = 100;
export const MAX_STORED_MESSAGES = 1000;
/** One message can carry a whole log, so a session is bounded by size too. */
export const MAX_STORED_CHARS = 2_000_000;
export const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** Sign-out waits for the wipe, but not for a browser that never answers. */
const CLEAR_TIMEOUT_MS = 2000;

/** A running agent changes its session every second, and a save rewrites it all. */
const FIRST_SAVE_DELAY_MS = 2000;
const SAVE_INTERVAL_MS = 30_000;

const STORES = ['owner', 'sessions', 'lists'] as const;

interface OwnerRow {
  account: string;
  generation: string;
  format: number;
}

interface SessionRow extends StoredSession {
  id: string;
  savedAt: number;
}

interface ListRow<T> {
  name: string;
  savedAt: number;
  data: T;
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Resolves once the transaction has committed, not when `work` does. */
async function inTransaction<T>(
  db: IDBDatabase,
  stores: readonly string[],
  mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  const tx = db.transaction([...stores], mode);
  const committed = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
  const [worked, commit] = await Promise.allSettled([work(tx), committed]);
  // An abort fails every open request too, and only the transaction says why.
  if (commit.status === 'rejected') throw commit.reason;
  if (worked.status === 'rejected') throw worked.reason;
  return worked.value;
}

/** The newest rows that fit the limits, as one unbroken run. */
export function boundStoredSession(session: StoredSession): StoredSession {
  const { messages } = session;
  let start = messages.length;
  let chars = 0;
  while (start > 0 && messages.length - start < MAX_STORED_MESSAGES) {
    const row = messages[start - 1];
    chars += row.content.length + JSON.stringify(row.message_metadata ?? null).length;
    if (chars > MAX_STORED_CHARS) break;
    start -= 1;
  }
  return {
    // Nothing shows the diff from here, and it can dwarf the conversation.
    instance: { ...session.instance, messages: [], git_diff: null },
    messages: messages.slice(start),
    hasOlder: session.hasOlder || start > 0,
  };
}

export class ClientCache {
  private db: Promise<IDBDatabase> | null = null;
  private account: string | null = null;
  private ownership: Promise<string> | null = null;
  private epoch = 0;
  private clearListeners = new Set<() => void>();

  constructor(
    /** Who is signed in, and on which backend; null when nobody is. */
    private readonly currentAccount: () => Promise<string | null>,
    private readonly now: () => number = Date.now,
    private readonly onAccountChange: () => void = () => {},
  ) {}

  /** Told to drop in-memory copies whenever the stored ones are dropped. */
  onClear(listener: () => void): () => void {
    this.clearListeners.add(listener);
    return () => this.clearListeners.delete(listener);
  }

  async clear(): Promise<void> {
    this.forget();
    const wiped = this.attempt(async () => {
      await inTransaction(await this.open(), STORES, 'readwrite', async (tx) => {
        for (const name of STORES) tx.objectStore(name).clear();
      });
    });
    await Promise.race([wiped, new Promise((resolve) => setTimeout(resolve, CLEAR_TIMEOUT_MS))]);
  }

  async readSession(id: string): Promise<StoredSession | null> {
    return this.withStore('sessions', 'readonly', async (store) => {
      const row: SessionRow | undefined = await result(store.get(id));
      if (!row || this.isExpired(row)) return null;
      return { instance: row.instance, messages: row.messages, hasOlder: row.hasOlder };
    });
  }

  async writeSession(id: string, session: StoredSession): Promise<void> {
    const row: SessionRow = { ...boundStoredSession(session), id, savedAt: this.now() };
    await this.withStore('sessions', 'readwrite', async (store) => {
      store.put(row);
      await this.evict(store);
    });
  }

  async deleteSession(id: string): Promise<void> {
    await this.withStore('sessions', 'readwrite', async (store) => {
      store.delete(id);
    });
  }

  async readList<T>(name: string): Promise<T | null> {
    return this.withStore('lists', 'readonly', async (store) => {
      const row: ListRow<T> | undefined = await result(store.get(name));
      return row && !this.isExpired(row) ? row.data : null;
    });
  }

  async writeList<T>(name: string, data: T): Promise<void> {
    const row: ListRow<T> = { name, data, savedAt: this.now() };
    await this.withStore('lists', 'readwrite', async (store) => {
      store.put(row);
    });
  }

  private isExpired(row: { savedAt: number }): boolean {
    return this.now() - row.savedAt > MAX_AGE_MS;
  }

  private async evict(sessions: IDBObjectStore): Promise<void> {
    const bySavedAt = sessions.index('savedAt');
    const expired = IDBKeyRange.upperBound(this.now() - MAX_AGE_MS, true);
    for (const key of await result(bySavedAt.getAllKeys(expired))) sessions.delete(key);
    const excess = (await result(sessions.count())) - MAX_STORED_SESSIONS;
    if (excess <= 0) return;
    for (const key of await result(bySavedAt.getAllKeys(null, excess))) sessions.delete(key);
  }

  private forget(): void {
    this.epoch += 1;
    this.account = null;
    this.ownership = null;
    for (const listener of [...this.clearListeners]) listener();
  }

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore('owner');
        db.createObjectStore('sessions', { keyPath: 'id' }).createIndex('savedAt', 'savedAt');
        db.createObjectStore('lists', { keyPath: 'name' });
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          this.db = null;
        };
        db.onclose = () => {
          this.db = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        this.db = null;
        reject(request.error);
      };
    });
    return this.db;
  }

  private claimGeneration(account: string): Promise<string> {
    if (this.ownership) return this.ownership;
    const taking = this.takeOwnership(account);
    this.account = account;
    this.ownership = taking;
    taking.catch(() => {
      if (this.ownership === taking) this.ownership = null;
    });
    return taking;
  }

  private async takeOwnership(account: string): Promise<string> {
    return inTransaction(await this.open(), STORES, 'readwrite', async (tx) => {
      const owners = tx.objectStore('owner');
      const owner: OwnerRow | undefined = await result(owners.get('owner'));
      if (owner && owner.account === account && owner.format === FORMAT) return owner.generation;
      const next: OwnerRow = {
        account,
        // crypto.randomUUID is missing on a self-hosted plain-http origin.
        generation: `${this.now()}-${Math.random().toString(36).slice(2)}`,
        format: FORMAT,
      };
      tx.objectStore('sessions').clear();
      tx.objectStore('lists').clear();
      owners.put(next, 'owner');
      return next.generation;
    });
  }

  private async withStore<T>(
    name: 'sessions' | 'lists',
    mode: 'readonly' | 'readwrite',
    work: (store: IDBObjectStore) => Promise<T>,
  ): Promise<T | null> {
    const { epoch } = this;
    return this.attempt(async () => {
      const account = await this.currentAccount();
      if (account === null) return null;
      if (this.account !== null && this.account !== account) {
        this.onAccountChange();
        return null;
      }
      const generation = await this.claimGeneration(account);
      // What a write carries was collected before the account went away.
      if (mode === 'readwrite' && this.epoch !== epoch) return null;
      return inTransaction(await this.open(), ['owner', name], mode, async (tx) => {
        const owner: OwnerRow | undefined = await result(tx.objectStore('owner').get('owner'));
        return owner?.generation === generation ? work(tx.objectStore(name)) : null;
      });
    });
  }

  /**
   * Private windows, blocked storage and full disks all make this an empty
   * cache, and none of them may break a page.
   */
  private async attempt<T>(work: () => Promise<T>): Promise<T | null> {
    if (typeof indexedDB === 'undefined') return null;
    try {
      return await work();
    } catch (error) {
      if (error instanceof DOMException && error.name === 'QuotaExceededError') {
        void this.db?.then((db) => db.close());
        this.db = null;
        this.ownership = null;
        indexedDB.deleteDatabase(DB_NAME);
      }
      console.warn('[client-cache] continuing without it:', error);
      return null;
    }
  }
}

async function signedInAccount(): Promise<string | null> {
  if (isDesktopLocal()) return null;
  const user = await readSessionUserId();
  return user ? `${getCloudApiBase()}|${user}` : null;
}

export const clientCache = new ClientCache(signedInAccount, Date.now, () =>
  window.location.reload(),
);

export const cacheSaves = new SaveQueue(FIRST_SAVE_DELAY_MS, SAVE_INTERVAL_MS);
clientCache.onClear(() => cacheSaves.cancel());

export interface CachedList<T> {
  read(): Promise<T | null>;
  save(data: T): void;
}

export function cachedList<T>(name: string): CachedList<T> {
  return {
    read: () => clientCache.readList<T>(name),
    save: (data) => cacheSaves.schedule(name, () => void clientCache.writeList(name, data)),
  };
}
