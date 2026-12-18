import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentInstanceDetail, MessageResponse } from '@/lib/backend-api';
import {
  boundStoredSession,
  ClientCache,
  MAX_AGE_MS,
  MAX_STORED_CHARS,
  MAX_STORED_MESSAGES,
  MAX_STORED_SESSIONS,
} from '@/lib/client-cache';
import type { StoredSession } from '@/lib/message-store';

function message(n: number, content = `message ${n}`): MessageResponse {
  return {
    id: `m${n}`,
    content,
    sender_type: 'agent',
    created_at: new Date(Date.UTC(2026, 6, 10) + n * 1000).toISOString(),
    requires_user_input: false,
    message_metadata: null,
  };
}

function session(id: string, messages: MessageResponse[] = [message(1)]): StoredSession {
  const instance: AgentInstanceDetail = {
    id,
    agent_type_id: 'at-1',
    agent_type_name: 'Claude Code',
    name: null,
    status: 'ACTIVE',
    started_at: '2026-07-10T00:00:00Z',
    ended_at: null,
    git_diff: 'a long diff',
    messages: [],
    last_read_message_id: null,
  };
  return { instance, messages, hasOlder: false };
}

const ALICE = 'https://api.example.com|alice';
const BOB = 'https://api.example.com|bob';

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
});

describe('ClientCache', () => {
  it('gives back what an earlier page load stored', async () => {
    await new ClientCache(async () => ALICE).writeSession('s1', session('s1'));
    await new ClientCache(async () => ALICE).writeList('tasks', ['t1']);

    const reloaded = new ClientCache(async () => ALICE);
    expect((await reloaded.readSession('s1'))?.messages).toEqual([message(1)]);
    expect(await reloaded.readList('tasks')).toEqual(['t1']);
    expect(await reloaded.readSession('s2')).toBeNull();
  });

  it('holds nothing for someone signed out', async () => {
    const cache = new ClientCache(async () => null);
    await cache.writeList('tasks', ['t1']);
    expect(await cache.readList('tasks')).toBeNull();
    expect(await new ClientCache(async () => ALICE).readList('tasks')).toBeNull();
  });

  it('drops one account for the next, and never brings it back', async () => {
    await new ClientCache(async () => ALICE).writeSession('s1', session('s1'));
    expect(await new ClientCache(async () => BOB).readSession('s1')).toBeNull();
    expect(await new ClientCache(async () => ALICE).readSession('s1')).toBeNull();
  });

  it('stores nothing more from a page whose account changed under it', async () => {
    let account: string | null = ALICE;
    const onAccountChange = vi.fn();
    const cache = new ClientCache(async () => account, Date.now, onAccountChange);
    await cache.writeList('tasks', ['alice']);
    account = null;
    await cache.writeList('tasks', ['alice, signed out']);
    expect(onAccountChange).not.toHaveBeenCalled();

    account = BOB;
    await cache.writeList('tasks', ['alice, later']);
    expect(onAccountChange).toHaveBeenCalledOnce();
    await cache.writeList('tasks', ['alice, later still']);

    expect(await new ClientCache(async () => BOB).readList('tasks')).toBeNull();
  });

  it('takes the next account after a sign-out', async () => {
    let account = ALICE;
    const onAccountChange = vi.fn();
    const cache = new ClientCache(async () => account, Date.now, onAccountChange);
    await cache.writeList('tasks', ['alice']);
    await cache.clear();

    account = BOB;
    await cache.writeList('tasks', ['bob']);

    expect(await cache.readList('tasks')).toEqual(['bob']);
    expect(onAccountChange).not.toHaveBeenCalled();
  });

  it('ignores another tab still writing for the previous account', async () => {
    const staleTab = new ClientCache(async () => ALICE);
    await staleTab.writeList('tasks', ['alice']);
    const tab = new ClientCache(async () => BOB);
    await tab.writeList('tasks', ['bob']);

    await staleTab.writeList('tasks', ['alice, later']);

    expect(await tab.readList('tasks')).toEqual(['bob']);
    expect(await staleTab.readList('tasks')).toBeNull();
  });

  it('wipes everything on clear, writes in flight included', async () => {
    const cache = new ClientCache(async () => ALICE);
    await cache.writeSession('s1', session('s1'));
    const inFlight = cache.writeSession('s2', session('s2'));
    await cache.clear();
    await inFlight;

    const reloaded = new ClientCache(async () => ALICE);
    expect(await reloaded.readSession('s1')).toBeNull();
    expect(await reloaded.readSession('s2')).toBeNull();
  });

  it('forgets a deleted session', async () => {
    const cache = new ClientCache(async () => ALICE);
    await cache.writeSession('s1', session('s1'));
    await cache.deleteSession('s1');
    expect(await cache.readSession('s1')).toBeNull();
  });

  it('expires what has not been saved for a month', async () => {
    let now = Date.UTC(2026, 6, 10);
    const cache = new ClientCache(async () => ALICE, () => now);
    await cache.writeSession('s1', session('s1'));
    await cache.writeList('tasks', ['t1']);

    now += MAX_AGE_MS;
    expect(await cache.readList('tasks')).toEqual(['t1']);
    now += 1;
    expect(await cache.readSession('s1')).toBeNull();
    expect(await cache.readList('tasks')).toBeNull();
  });

  it('evicts the session saved longest ago', async () => {
    let now = Date.UTC(2026, 6, 10);
    const cache = new ClientCache(async () => ALICE, () => now);
    for (let n = 0; n < MAX_STORED_SESSIONS; n += 1) {
      now += 1000;
      await cache.writeSession(`s${n}`, session(`s${n}`));
    }
    now += 1000;
    await cache.writeSession('s0', session('s0'));
    now += 1000;
    await cache.writeSession('new', session('new'));

    expect(await cache.readSession('s1')).toBeNull();
    expect(await cache.readSession('s0')).not.toBeNull();
    expect(await cache.readSession('s2')).not.toBeNull();
    expect(await cache.readSession('new')).not.toBeNull();
  });

  it('starts over once the disk is full', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cache = new ClientCache(async () => ALICE);
    await cache.writeSession('s1', session('s1'));
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (
      this: IDBObjectStore,
    ) {
      const request = this.get('anything');
      Reflect.get(this.transaction, '_abort').call(this.transaction, 'QuotaExceededError');
      return request;
    });
    await cache.writeSession('s2', session('s2'));
    put.mockRestore();

    await cache.writeSession('s3', session('s3'));
    expect(await cache.readSession('s1')).toBeNull();
    expect(await cache.readSession('s3')).not.toBeNull();
  });

  it('is an empty cache where the browser has no storage', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const cache = new ClientCache(async () => ALICE);
    await cache.writeSession('s1', session('s1'));
    expect(await cache.readSession('s1')).toBeNull();
    await cache.clear();
  });

  it('is an empty cache where the browser refuses storage', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('indexedDB', {
      open: () => {
        throw new DOMException('blocked', 'SecurityError');
      },
    });
    const cache = new ClientCache(async () => ALICE);
    await cache.writeSession('s1', session('s1'));
    expect(await cache.readSession('s1')).toBeNull();
    await cache.clear();
  });
});

describe('boundStoredSession', () => {
  it('keeps the newest messages and says older ones exist', () => {
    const messages = Array.from({ length: MAX_STORED_MESSAGES + 5 }, (_, n) => message(n));
    const bounded = boundStoredSession(session('s1', messages));
    expect(bounded.messages).toEqual(messages.slice(5));
    expect(bounded.hasOlder).toBe(true);
  });

  it('stops at the size limit without skipping over a large message', () => {
    const huge = 'x'.repeat(MAX_STORED_CHARS);
    const bounded = boundStoredSession(session('s1', [message(1), message(2, huge), message(3)]));
    expect(bounded.messages.map((m) => m.id)).toEqual(['m3']);
    expect(bounded.hasOlder).toBe(true);
  });

  it('leaves a small session whole, without its diff', () => {
    const bounded = boundStoredSession(session('s1'));
    expect(bounded.messages).toHaveLength(1);
    expect(bounded.hasOlder).toBe(false);
    expect(bounded.instance.git_diff).toBeNull();
  });
});
