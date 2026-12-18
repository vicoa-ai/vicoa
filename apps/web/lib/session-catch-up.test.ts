import { describe, expect, it, vi } from 'vitest';
import type { AgentInstanceDetail, MessageResponse } from '@/lib/backend-api';
import { MessageStore } from '@/lib/message-store';
import { catchUpSession, type CatchUpOptions } from '@/lib/session-catch-up';
import type { FetchMessagesResult, NewMessageBody } from '@/lib/ws-client';

/** Message n of a session that gets one a second. */
const at = (n: number) => new Date(Date.UTC(2026, 6, 10) + n * 1000).toISOString();

function row(n: number): MessageResponse {
  return {
    id: `m${n}`,
    content: `message ${n}`,
    sender_type: 'agent',
    created_at: at(n),
    requires_user_input: false,
    message_metadata: null,
  };
}

const body = (n: number): NewMessageBody => ({
  ...row(n),
  t: 'new-message',
  instance_id: 's1',
  sender_user_id: null,
  message_metadata: null,
});

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

function detail(from: number, to: number): AgentInstanceDetail {
  return {
    id: 's1',
    agent_type_id: 'at-1',
    agent_type_name: 'Claude Code',
    name: null,
    status: 'ACTIVE',
    started_at: at(0),
    ended_at: null,
    git_diff: null,
    messages: range(from, to).map(row),
    last_read_message_id: null,
  };
}

const page = (from: number, to: number, hasMore = false): FetchMessagesResult => ({
  rows: range(from, to).map(body),
  has_more: hasMore,
  resync: false,
});

const numbers = (store: MessageStore) =>
  store.getSnapshot('s1')?.messages.map((m) => Number(m.id.slice(1)));

function storedUpTo(to: number): MessageStore {
  const store = new MessageStore();
  const { messages, ...instance } = detail(1, to);
  store.restore('s1', { instance: { ...instance, messages: [] }, messages, hasOlder: false });
  return store;
}

function run(store: MessageStore, over: Partial<CatchUpOptions>) {
  return catchUpSession({
    store,
    instanceId: 's1',
    fetchMessages: async () => page(1, 0),
    deliver: (rows) =>
      store.appendOrMerge('s1', rows.map(({ t: _t, instance_id: _id, ...m }) => ({
        ...m,
        created_at: m.created_at ?? '',
      }))),
    loadNewestPage: async () => {},
    isCurrent: () => true,
    ...over,
  });
}

describe('catchUpSession', () => {
  it('appends what one page covers, without loading the newest page', async () => {
    const store = storedUpTo(10);
    const loadNewestPage = vi.fn(async () => {});
    const fetchMessages = vi.fn(async () => page(8, 12));

    expect(await run(store, { fetchMessages, loadNewestPage })).toBe(true);

    expect(fetchMessages).toHaveBeenCalledWith({ created_at: at(10), id: null });
    expect(numbers(store)).toEqual(range(1, 12));
    expect(loadNewestPage).not.toHaveBeenCalled();
  });

  it('drops the old part rather than leave a hole after a long absence', async () => {
    const store = storedUpTo(10);
    const fetchMessages = vi
      .fn<CatchUpOptions['fetchMessages']>()
      .mockResolvedValueOnce(page(8, 20, true))
      .mockResolvedValueOnce(page(98, 101));
    const loadNewestPage = async () => {
      store.hydrateFromDetail('s1', detail(80, 100), { hasOlder: true });
    };

    expect(await run(store, { fetchMessages, loadNewestPage })).toBe(true);

    expect(fetchMessages).toHaveBeenLastCalledWith({ created_at: at(100), id: null });
    expect(numbers(store)).toEqual(range(80, 101));
    expect(store.getSnapshot('s1')?.hasOlder).toBe(true);
  });

  it('keeps the old part when its page reaches the newest one', async () => {
    const store = storedUpTo(10);
    const fetchMessages = vi
      .fn<CatchUpOptions['fetchMessages']>()
      .mockResolvedValueOnce(page(8, 20, true))
      .mockResolvedValueOnce(page(28, 30));
    const loadNewestPage = async () => {
      store.hydrateFromDetail('s1', detail(15, 30), { hasOlder: true });
    };

    expect(await run(store, { fetchMessages, loadNewestPage })).toBe(true);

    expect(numbers(store)).toEqual(range(1, 30));
    expect(store.getSnapshot('s1')?.hasOlder).toBe(false);
  });

  it('discards its page when the newest one landed first and does not join it', async () => {
    const store = storedUpTo(10);
    const fetchMessages = vi
      .fn<CatchUpOptions['fetchMessages']>()
      .mockImplementationOnce(async () => {
        store.hydrateFromDetail('s1', detail(80, 100), { hasOlder: true });
        return page(8, 20, true);
      })
      .mockResolvedValueOnce(page(98, 100));
    const loadNewestPage = vi.fn(async () => {});

    expect(await run(store, { fetchMessages, loadNewestPage })).toBe(true);

    expect(numbers(store)).toEqual(range(80, 100));
    expect(loadNewestPage).not.toHaveBeenCalled();
  });

  it('reads on when a page holds only messages it already has', async () => {
    const store = storedUpTo(10);
    const fetchMessages = vi
      .fn<CatchUpOptions['fetchMessages']>()
      .mockResolvedValueOnce(page(5, 9, true))
      .mockResolvedValueOnce(page(10, 12));

    expect(await run(store, { fetchMessages })).toBe(true);

    expect(fetchMessages).toHaveBeenLastCalledWith({ created_at: at(9), id: 'm9' });
    expect(numbers(store)).toEqual(range(1, 12));
  });

  it('falls back to the newest page when the fetch fails', async () => {
    const store = storedUpTo(10);
    const fetchMessages = vi
      .fn<CatchUpOptions['fetchMessages']>()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(page(12, 12));
    const loadNewestPage = async () => {
      store.hydrateFromDetail('s1', detail(5, 12), { hasOlder: true });
    };

    expect(await run(store, { fetchMessages, loadNewestPage })).toBe(true);
    expect(numbers(store)).toEqual(range(1, 12));
  });

  it('lets held-back live messages through, then gives up, when nothing can be fetched', async () => {
    const store = storedUpTo(10);
    const deliver = vi.fn();
    const fetchMessages = vi.fn(async () => Promise.reject(new Error('offline')));

    expect(await run(store, { fetchMessages, deliver })).toBe(false);

    expect(deliver).toHaveBeenCalledWith([]);
    expect(fetchMessages).toHaveBeenCalledOnce();
    expect(store.resumePoint('s1')).toBe(at(10));
  });

  it('leaves everything to a newer connection', async () => {
    const store = storedUpTo(10);
    const deliver = vi.fn();

    expect(
      await run(store, {
        fetchMessages: async () => page(8, 12),
        deliver,
        isCurrent: () => false,
      }),
    ).toBe(false);

    expect(deliver).not.toHaveBeenCalled();
  });
});
