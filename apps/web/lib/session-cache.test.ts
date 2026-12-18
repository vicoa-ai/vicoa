import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentInstanceDetail } from '@/lib/backend-api';
import { clientCache } from '@/lib/client-cache';
import { getMessageStore } from '@/lib/message-store';
import { forgetSession, restoreSession, startSessionCache } from '@/lib/session-cache';

vi.mock('@/lib/auth/browser-token', () => ({
  readSessionUserId: async () => 'alice',
}));

function detail(id: string, over: Partial<AgentInstanceDetail> = {}): AgentInstanceDetail {
  return {
    id,
    agent_type_id: 'at-1',
    agent_type_name: 'Claude Code',
    name: 'Stored',
    status: 'ACTIVE',
    started_at: '2026-07-10T00:00:00Z',
    ended_at: null,
    git_diff: null,
    messages: [
      {
        id: `${id}-m1`,
        content: 'hello',
        sender_type: 'agent',
        created_at: '2026-07-10T01:00:00Z',
        requires_user_input: false,
        message_metadata: null,
      },
    ],
    last_read_message_id: null,
    ...over,
  };
}

const store = getMessageStore();
let stop: () => void;

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'hidden' }));
  stop = startSessionCache();
});

afterEach(async () => {
  stop();
  await clientCache.clear();
  vi.unstubAllGlobals();
});

/** Write what is waiting, as the page does when it goes to the background. */
const hidePage = () => document.dispatchEvent(new Event('visibilitychange'));

describe('session cache', () => {
  it('puts a session back after a reload', async () => {
    store.hydrateFromDetail('kept', detail('kept'));
    hidePage();
    await vi.waitFor(async () => expect(await clientCache.readSession('kept')).not.toBeNull());

    store.clear();
    await restoreSession('kept');

    expect(store.getSnapshot('kept')).toMatchObject({
      instance: { name: 'Stored' },
      messages: [{ id: 'kept-m1' }],
      lastFetchedAt: 0,
    });
  });

  it("stores no copy of someone else's session", async () => {
    store.hydrateFromDetail('shared', detail('shared', { is_owner: false }));
    store.hydrateFromDetail('own', detail('own'));
    hidePage();
    await vi.waitFor(async () => expect(await clientCache.readSession('own')).not.toBeNull());
    expect(await clientCache.readSession('shared')).toBeNull();
  });

  it('keeps a deleted session deleted, whatever still writes to it', async () => {
    store.hydrateFromDetail('gone', detail('gone'));
    hidePage();
    await vi.waitFor(async () => expect(await clientCache.readSession('gone')).not.toBeNull());

    forgetSession('gone');
    store.patchInstance('gone', { status: 'COMPLETED' });
    store.hydrateFromDetail('own', detail('own'));
    hidePage();

    await vi.waitFor(async () => expect(await clientCache.readSession('own')).not.toBeNull());
    expect(await clientCache.readSession('gone')).toBeNull();
  });

  it('drops the copy of a session that loads as deleted', async () => {
    store.hydrateFromDetail('gone-elsewhere', detail('gone-elsewhere'));
    hidePage();
    await vi.waitFor(async () =>
      expect(await clientCache.readSession('gone-elsewhere')).not.toBeNull(),
    );

    store.hydrateFromDetail(
      'gone-elsewhere',
      detail('gone-elsewhere', { status: 'DELETED', messages: [] }),
    );

    await vi.waitFor(async () =>
      expect(await clientCache.readSession('gone-elsewhere')).toBeNull(),
    );
  });

  it('drops the loaded sessions when the cache is cleared', async () => {
    store.hydrateFromDetail('own', detail('own'));
    await clientCache.clear();
    expect(store.getSnapshot('own')).toBeNull();
  });
});
