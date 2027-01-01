import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RpcError } from '@/lib/ws-client';
import type { ReadFileResult } from './rpc';
import {
  AUTOSAVE_MS,
  DRAFT_PERSIST_MS,
  WorkspaceFiles,
  baseKey,
  fileViewState,
  localDrafts,
  type DraftStorage,
  type StoredDraft,
  type WorkspaceFilesEnv,
  type WorkspaceFilesRpc,
} from './workspace-files';

function textFile(content: string, hash = `h:${content}`): ReadFileResult {
  return { content, encoding: 'utf-8', is_binary: false, size: content.length, truncated: false, content_hash: hash };
}

interface FakeDisk {
  files: Map<string, string>;
  rpc: WorkspaceFilesRpc;
  reads: string[];
  writes: Array<{ path: string; content: string; baseHash: string | null; force: boolean }>;
}

function fakeDisk(initial: Record<string, string>): FakeDisk {
  const files = new Map(Object.entries(initial));
  const reads: string[] = [];
  const writes: FakeDisk['writes'] = [];
  const rpc: WorkspaceFilesRpc = {
    listFiles: async (path) => ({
      entries: [...files.keys()]
        .filter((p) => (path === '' ? !p.includes('/') : p.startsWith(`${path}/`)))
        .map((p) => ({ name: p.split('/').pop() ?? p, type: 'file' as const })),
    }),
    readFile: async (path) => {
      reads.push(path);
      const content = files.get(path);
      if (content === undefined) throw new RpcError('path_not_found');
      return textFile(content);
    },
    statFile: async (path) => {
      const content = files.get(path);
      if (content === undefined) throw new RpcError('path_not_found');
      return { size: content.length, mtime: 0, content_hash: `h:${content}` };
    },
    writeFile: async (path, content, baseHash, force) => {
      writes.push({ path, content, baseHash, force });
      const onDisk = files.get(path);
      if (!force && onDisk !== undefined && baseHash !== `h:${onDisk}`) {
        return { conflict: true, content_hash: `h:${onDisk}` };
      }
      files.set(path, content);
      return { size: content.length, mtime: 0, content_hash: `h:${content}` };
    },
    gitShowFile: async (path, ref) => (ref === 'HEAD' && path === 'new.ts' ? { not_in_ref: true } : { content: `${ref || 'index'}:${path}` }),
  };
  return { files, rpc, reads, writes };
}

function memoryDrafts(initial: Record<string, StoredDraft> = {}): DraftStorage & { stored: Map<string, StoredDraft> } {
  const stored = new Map(Object.entries(initial));
  return {
    stored,
    read: (path) => stored.get(path) ?? null,
    write: (path, draft) => void stored.set(path, draft),
    remove: (path) => void stored.delete(path),
  };
}

function env(overrides: Partial<WorkspaceFilesEnv> = {}): WorkspaceFilesEnv {
  return {
    pageHidden: () => false,
    onPageVisible: () => () => {},
    onPageHide: () => () => {},
    autosaveEnabled: () => false,
    drafts: memoryDrafts(),
    ...overrides,
  };
}

function fakeStorage(): Storage {
  const data = new Map<string, string>();
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, String(v)),
    removeItem: (k) => void data.delete(k),
    clear: () => data.clear(),
    key: (i) => Array.from(data.keys())[i] ?? null,
    get length() {
      return data.size;
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

describe('WorkspaceFiles', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('loads an opened file into an editable buffer', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    const store = new WorkspaceFiles(disk.rpc, env());
    store.open('a.ts', 'tab-1');
    expect(store.getSnapshot().buffers.get('a.ts')?.loading).toBe(true);
    await flush();
    const buffer = store.getSnapshot().buffers.get('a.ts');
    expect(buffer?.loading).toBe(false);
    expect(buffer?.editing).toBe(true);
    expect(buffer?.draft).toBe('one');
    expect(buffer?.baseHash).toBe('h:one');
  });

  it('shares one buffer between holders and drops a clean one with the last', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    const store = new WorkspaceFiles(disk.rpc, env());
    store.open('a.ts', 'chat-1');
    await flush();
    store.updateDraft('a.ts', 'edited');
    store.open('a.ts', 'chat-2');
    await flush();
    // The second holder sees the first one's unsaved edit; nothing reloads it.
    expect(store.getSnapshot().buffers.get('a.ts')?.draft).toBe('edited');
    expect(disk.reads).toEqual(['a.ts']);
    expect(store.heldOnlyBy('a.ts', 'chat-1')).toBe(false);
    store.release('a.ts', 'chat-1');
    expect(store.heldOnlyBy('a.ts', 'chat-2')).toBe(true);
    store.updateDraft('a.ts', 'one');
    store.release('a.ts', 'chat-2');
    expect(store.getSnapshot().buffers.has('a.ts')).toBe(false);
  });

  it('keeps an unsaved edit when its last holder goes, and shows it on the next open', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    const store = new WorkspaceFiles(disk.rpc, env());
    store.open('a.ts', 'tab-1');
    await flush();
    store.updateDraft('a.ts', 'edited');
    store.release('a.ts', 'tab-1');
    expect(store.getSnapshot().buffers.get('a.ts')?.draft).toBe('edited');
    store.open('a.ts', 'tab-2');
    await flush();
    expect(store.getSnapshot().buffers.get('a.ts')).toMatchObject({ draft: 'edited', dirty: true });
    expect(disk.reads).toEqual(['a.ts']);
  });

  it('discarding an edit nobody holds drops the buffer and the kept draft', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    const drafts = memoryDrafts();
    const store = new WorkspaceFiles(disk.rpc, env({ drafts }));
    store.open('a.ts', 'tab-1');
    await flush();
    store.updateDraft('a.ts', 'edited');
    vi.advanceTimersByTime(DRAFT_PERSIST_MS);
    expect(drafts.stored.get('a.ts')).toEqual({ draft: 'edited', baseHash: 'h:one' });
    store.discardDraft('a.ts');
    expect(store.getSnapshot().buffers.get('a.ts')).toMatchObject({ draft: 'one', dirty: false });
    store.release('a.ts', 'tab-1');
    expect(store.getSnapshot().buffers.has('a.ts')).toBe(false);
    expect(drafts.stored.has('a.ts')).toBe(false);
    expect(disk.files.get('a.ts')).toBe('one');
  });

  it('drops a released buffer once its save lands', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    const store = new WorkspaceFiles(disk.rpc, env());
    store.open('a.ts', 'tab-1');
    await flush();
    store.updateDraft('a.ts', 'two');
    const saving = store.save('a.ts');
    store.release('a.ts', 'tab-1');
    expect(store.getSnapshot().buffers.has('a.ts')).toBe(true);
    await saving;
    expect(disk.files.get('a.ts')).toBe('two');
    expect(store.getSnapshot().buffers.has('a.ts')).toBe(false);
  });

  it('refreshes a clean buffer in place when another holder opens it', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    const store = new WorkspaceFiles(disk.rpc, env());
    store.open('a.ts', 'chat-1');
    await flush();
    disk.files.set('a.ts', 'two');
    store.open('a.ts', 'chat-2');
    expect(store.getSnapshot().buffers.get('a.ts')?.loading).toBe(false);
    await flush();
    expect(store.getSnapshot().buffers.get('a.ts')?.draft).toBe('two');
  });

  it('drops a read that lands after the file was released', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    const store = new WorkspaceFiles(disk.rpc, env());
    store.open('a.ts', 'tab-1');
    store.release('a.ts', 'tab-1');
    await flush();
    expect(store.getSnapshot().buffers.has('a.ts')).toBe(false);
  });

  it('reports a file that will not load as an error, and retries on the next open', async () => {
    const disk = fakeDisk({});
    const store = new WorkspaceFiles(disk.rpc, env());
    store.open('gone.ts', 'tab-1');
    await flush();
    expect(store.getSnapshot().buffers.get('gone.ts')?.error).toBe('path_not_found');
    disk.files.set('gone.ts', 'back');
    store.open('gone.ts', 'tab-1');
    await flush();
    expect(store.getSnapshot().buffers.get('gone.ts')?.result?.content).toBe('back');
  });

  it('saves the draft and keeps keystrokes typed during the write dirty', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    const store = new WorkspaceFiles(disk.rpc, env());
    store.open('a.ts', 'tab-1');
    await flush();
    expect(store.updateDraft('a.ts', 'two')).toBe(true);
    const saving = store.save('a.ts');
    store.updateDraft('a.ts', 'three');
    await saving;
    const buffer = store.getSnapshot().buffers.get('a.ts');
    expect(disk.files.get('a.ts')).toBe('two');
    expect(buffer?.baseHash).toBe('h:two');
    expect(buffer?.dirty).toBe(true);
    expect(disk.writes[0]).toMatchObject({ path: 'a.ts', content: 'two', baseHash: 'h:one', force: false });
  });

  it('flags a conflict instead of overwriting a file that changed on disk', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    const store = new WorkspaceFiles(disk.rpc, env());
    store.open('a.ts', 'tab-1');
    await flush();
    store.updateDraft('a.ts', 'mine');
    disk.files.set('a.ts', 'theirs');
    await store.save('a.ts');
    expect(store.getSnapshot().buffers.get('a.ts')?.externalChange).toBe(true);
    expect(disk.files.get('a.ts')).toBe('theirs');
    await store.save('a.ts', { force: true });
    expect(disk.files.get('a.ts')).toBe('mine');
    expect(store.getSnapshot().buffers.get('a.ts')?.externalChange).toBe(false);
  });

  it('reports a save once it is on disk, and not one the disk refused', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    const store = new WorkspaceFiles(disk.rpc, env());
    const onDisk: Array<string | undefined> = [];
    const stop = store.onSaved(() => onDisk.push(disk.files.get('a.ts')));
    store.open('a.ts', 'tab');
    await flush();
    store.updateDraft('a.ts', 'two');
    await store.save('a.ts');
    expect(onDisk).toEqual(['two']);

    disk.files.set('a.ts', 'theirs');
    store.updateDraft('a.ts', 'mine');
    await store.save('a.ts');
    expect(onDisk).toEqual(['two']);

    stop();
    await store.save('a.ts', { force: true });
    expect(onDisk).toEqual(['two']);
  });

  it('autosaves after the debounce when the preference is on', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    const store = new WorkspaceFiles(disk.rpc, env({ autosaveEnabled: () => true }));
    store.open('a.ts', 'tab-1');
    await flush();
    store.updateDraft('a.ts', 'two');
    expect(disk.writes).toHaveLength(0);
    vi.advanceTimersByTime(AUTOSAVE_MS);
    await flush();
    expect(disk.files.get('a.ts')).toBe('two');
  });

  it('polls: a clean buffer takes the new content, an edited one gets the banner', async () => {
    const disk = fakeDisk({ 'clean.ts': 'a', 'edited.ts': 'b' });
    const store = new WorkspaceFiles(disk.rpc, env());
    store.open('clean.ts', 'tab-1');
    store.open('edited.ts', 'tab-1');
    await flush();
    store.updateDraft('edited.ts', 'b + mine');
    disk.files.set('clean.ts', 'a2');
    disk.files.set('edited.ts', 'b2');
    await store.poll();
    await flush();
    const snap = store.getSnapshot();
    expect(snap.buffers.get('clean.ts')?.draft).toBe('a2');
    expect(snap.buffers.get('edited.ts')?.externalChange).toBe(true);
    expect(snap.buffers.get('edited.ts')?.draft).toBe('b + mine');
  });

  it('stores the draft within DRAFT_PERSIST_MS of the first keystroke while typing goes on', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    const drafts = memoryDrafts();
    const store = new WorkspaceFiles(disk.rpc, env({ drafts }));
    store.open('a.ts', 'tab-1');
    await flush();
    store.updateDraft('a.ts', 'tw');
    vi.advanceTimersByTime(DRAFT_PERSIST_MS / 2);
    store.updateDraft('a.ts', 'two');
    vi.advanceTimersByTime(DRAFT_PERSIST_MS / 2);
    expect(drafts.stored.get('a.ts')).toEqual({ draft: 'two', baseHash: 'h:one' });
  });

  it('forgets the stored draft once it is saved', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    const drafts = memoryDrafts();
    const store = new WorkspaceFiles(disk.rpc, env({ drafts }));
    store.open('a.ts', 'tab-1');
    await flush();
    store.updateDraft('a.ts', 'two');
    vi.advanceTimersByTime(DRAFT_PERSIST_MS);
    expect(drafts.stored.has('a.ts')).toBe(true);
    await store.save('a.ts');
    expect(drafts.stored.has('a.ts')).toBe(false);
  });

  it('forgets the kept draft as soon as the edit is typed back to the file', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    const drafts = memoryDrafts();
    const store = new WorkspaceFiles(disk.rpc, env({ drafts }));
    store.open('a.ts', 'tab-1');
    await flush();
    store.updateDraft('a.ts', 'two');
    vi.advanceTimersByTime(DRAFT_PERSIST_MS);
    store.updateDraft('a.ts', 'one');
    expect(drafts.stored.has('a.ts')).toBe(false);
  });

  it('writes a pending draft when the page goes away', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    const drafts = memoryDrafts();
    let pageHide = () => {};
    const store = new WorkspaceFiles(
      disk.rpc,
      env({
        drafts,
        onPageHide: (fn) => {
          pageHide = fn;
          return () => {};
        },
      }),
    );
    store.open('a.ts', 'tab-1');
    await flush();
    store.updateDraft('a.ts', 'two');
    expect(drafts.stored.has('a.ts')).toBe(false);
    pageHide();
    expect(drafts.stored.get('a.ts')).toEqual({ draft: 'two', baseHash: 'h:one' });
  });

  it('opens a file on top of the draft the device kept for it', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    const drafts = memoryDrafts({ 'a.ts': { draft: 'kept', baseHash: 'h:one' } });
    const store = new WorkspaceFiles(disk.rpc, env({ drafts }));
    store.open('a.ts', 'tab-1');
    await flush();
    expect(store.getSnapshot().buffers.get('a.ts')).toMatchObject({
      draft: 'kept',
      dirty: true,
      baseHash: 'h:one',
      externalChange: false,
    });
    await store.save('a.ts');
    expect(disk.files.get('a.ts')).toBe('kept');
  });

  it('flags a kept draft whose file changed on disk since, and saves it only when forced', async () => {
    const disk = fakeDisk({ 'a.ts': 'theirs' });
    const drafts = memoryDrafts({ 'a.ts': { draft: 'mine', baseHash: 'h:one' } });
    const store = new WorkspaceFiles(disk.rpc, env({ drafts }));
    store.open('a.ts', 'tab-1');
    await flush();
    expect(store.getSnapshot().buffers.get('a.ts')).toMatchObject({ draft: 'mine', externalChange: true });
    await store.save('a.ts');
    expect(disk.files.get('a.ts')).toBe('theirs');
    await store.takeDiskContent('a.ts');
    expect(store.getSnapshot().buffers.get('a.ts')).toMatchObject({ draft: 'theirs', dirty: false });
    expect(drafts.stored.has('a.ts')).toBe(false);
  });

  it('keeps a kept draft through a failed first load, for the retry', async () => {
    const disk = fakeDisk({});
    const drafts = memoryDrafts({ 'a.ts': { draft: 'kept', baseHash: 'h:one' } });
    const store = new WorkspaceFiles(disk.rpc, env({ drafts }));
    store.open('a.ts', 'tab-1');
    await flush();
    expect(store.getSnapshot().buffers.get('a.ts')?.error).toBe('path_not_found');
    disk.files.set('a.ts', 'one');
    store.open('a.ts', 'tab-1');
    await flush();
    expect(store.getSnapshot().buffers.get('a.ts')).toMatchObject({ draft: 'kept', dirty: true });
  });

  it('forgets a kept draft that matches the file', async () => {
    const disk = fakeDisk({ 'a.ts': 'same' });
    const drafts = memoryDrafts({ 'a.ts': { draft: 'same', baseHash: 'h:old' } });
    const store = new WorkspaceFiles(disk.rpc, env({ drafts }));
    store.open('a.ts', 'tab-1');
    await flush();
    expect(store.getSnapshot().buffers.get('a.ts')).toMatchObject({ dirty: false, baseHash: 'h:same' });
    expect(drafts.stored.has('a.ts')).toBe(false);
  });

  it('stops a poll round when the daemon is unreachable', async () => {
    const disk = fakeDisk({ 'a.ts': 'a', 'b.ts': 'b' });
    const stats: string[] = [];
    const store = new WorkspaceFiles(
      {
        ...disk.rpc,
        statFile: async (path) => {
          stats.push(path);
          throw new RpcError('target_disconnected');
        },
      },
      env(),
    );
    store.open('a.ts', 'tab-1');
    store.open('b.ts', 'tab-1');
    await flush();
    await store.poll();
    expect(stats).toEqual(['a.ts']);
    // Held off by the backoff: the next round asks nothing.
    await store.poll();
    expect(stats).toEqual(['a.ts']);
  });

  it('keeps cached entries through a failed listing refresh', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    let fail = false;
    const store = new WorkspaceFiles(
      {
        ...disk.rpc,
        listFiles: async (path) => {
          if (fail) throw new RpcError('timeout');
          return disk.rpc.listFiles(path);
        },
      },
      env(),
    );
    await store.fetchListing('');
    expect(store.getSnapshot().listings.get('')).toEqual([{ name: 'a.ts', type: 'file' }]);
    fail = true;
    await store.fetchListing('');
    expect(store.getSnapshot().listings.get('')).toEqual([{ name: 'a.ts', type: 'file' }]);
    expect(store.getSnapshot().rootError).toBe('timeout');
    await store.fetchListing('src');
    expect(store.getSnapshot().listings.has('src')).toBe(false);
    expect(store.getSnapshot().listingErrors.get('src')).toBe('timeout');
  });

  it('refreshes a root that was asked for, also when its first read failed', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    let offline = true;
    const listed: string[] = [];
    const store = new WorkspaceFiles(
      {
        ...disk.rpc,
        listFiles: async (path) => {
          listed.push(path);
          if (offline) throw new RpcError('timeout');
          return disk.rpc.listFiles(path);
        },
      },
      env(),
    );
    store.refreshListings(['src']);
    expect(listed).toEqual(['src']);
    await store.fetchListing('');
    expect(store.getSnapshot().rootError).toBe('timeout');
    offline = false;
    store.refreshListings([]);
    await vi.waitFor(() => expect(store.getSnapshot().rootError).toBeNull());
    expect(store.getSnapshot().listings.get('')).toEqual([{ name: 'a.ts', type: 'file' }]);
  });

  it('never opens a PDF for editing, even one the machine read as text', async () => {
    const store = new WorkspaceFiles(fakeDisk({ 'invoice.pdf': '%PDF-1.4' }).rpc, env());
    store.open('invoice.pdf', 'tab-1');
    await vi.waitFor(() => expect(store.getSnapshot().buffers.get('invoice.pdf')?.loading).toBe(false));
    expect(store.getSnapshot().buffers.get('invoice.pdf')?.editing).toBe(false);
  });

  it('loads diff baselines per revision and only once', async () => {
    const disk = fakeDisk({ 'a.ts': 'one', 'new.ts': 'fresh' });
    const shows: string[] = [];
    const store = new WorkspaceFiles(
      {
        ...disk.rpc,
        gitShowFile: async (path, ref, repo) => {
          shows.push(`${ref}:${path}`);
          return disk.rpc.gitShowFile(path, ref, repo);
        },
      },
      env(),
    );
    store.open('a.ts', 'tab-1');
    store.open('new.ts', 'tab-1');
    store.ensureBase('a.ts', 'HEAD');
    store.ensureBase('a.ts', 'HEAD');
    store.ensureBase('a.ts', 'index');
    store.ensureBase('new.ts', 'HEAD');
    await flush();
    const bases = store.getSnapshot().bases;
    expect(bases.get(baseKey('a.ts', 'HEAD'))?.content).toBe('HEAD:a.ts');
    expect(bases.get(baseKey('a.ts', 'index'))?.content).toBe('index:a.ts');
    expect(bases.get(baseKey('new.ts', 'HEAD'))).toEqual({ loading: false, content: '', error: null });
    expect(shows).toEqual(['HEAD:a.ts', ':a.ts', 'HEAD:new.ts']);
  });

  it('reads a loaded baseline again, keeping it on screen until a different one is in', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    let staged = async (): Promise<{ content: string }> => ({ content: 'first' });
    const store = new WorkspaceFiles({ ...disk.rpc, gitShowFile: () => staged() }, env());
    const base = () => store.getSnapshot().bases.get(baseKey('a.ts', 'index'));
    store.open('a.ts', 'tab-1');
    store.ensureBase('a.ts', 'index');
    await flush();
    const first = base();
    expect(first?.content).toBe('first');

    store.ensureBase('a.ts', 'index');
    await flush();
    expect(base()).toBe(first);

    staged = async () => {
      throw new RpcError('timeout');
    };
    store.ensureBase('a.ts', 'index');
    await flush();
    expect(base()).toBe(first);

    staged = async () => ({ content: 'second' });
    store.ensureBase('a.ts', 'index');
    expect(base()).toBe(first);
    await flush();
    expect(base()).toEqual({ loading: false, content: 'second', error: null });
  });

  it('does not go back to loading when a file without a usable baseline is read again', async () => {
    const disk = fakeDisk({ 'a.bin': 'one' });
    const store = new WorkspaceFiles({ ...disk.rpc, gitShowFile: async () => ({ is_binary: true }) }, env());
    store.open('a.bin', 'tab-1');
    store.ensureBase('a.bin', 'HEAD');
    await flush();
    const base = store.getSnapshot().bases.get(baseKey('a.bin', 'HEAD'));
    expect(base?.error).toBe('unsupported');
    store.ensureBase('a.bin', 'HEAD');
    expect(store.getSnapshot().bases.get(baseKey('a.bin', 'HEAD'))).toBe(base);
  });

  it('reads the merge base with a branch once', async () => {
    const disk = fakeDisk({ 'a.ts': 'one' });
    let reads = 0;
    const store = new WorkspaceFiles(
      {
        ...disk.rpc,
        gitShowFile: async () => {
          reads += 1;
          return { content: 'then' };
        },
      },
      env(),
    );
    const branch = { commit: 'abcdef1', branch: 'main' };
    store.open('a.ts', 'tab-1');
    store.ensureBase('a.ts', branch);
    await flush();
    store.ensureBase('a.ts', branch);
    await flush();
    expect(reads).toBe(1);
  });

  it('reads a baseline from the repository holding the file, and forgets it with the file', async () => {
    const disk = fakeDisk({ 'web/a.ts': 'one', 'web/new-name.ts': 'two' });
    const shows: string[] = [];
    const store = new WorkspaceFiles(
      {
        ...disk.rpc,
        gitShowFile: async (path, ref, repo) => {
          shows.push(`${repo}@${ref}:${path}`);
          return { content: `${ref}:${path}` };
        },
      },
      env(),
    );
    const branch = { commit: 'abc1234', branch: 'origin/main' };
    const renamed = { ...branch, path: 'old-name.ts' };
    store.open('web/a.ts', 'tab-1');
    store.open('web/new-name.ts', 'tab-1');
    await flush();
    store.ensureBase('web/a.ts', 'HEAD', 'web');
    store.ensureBase('web/a.ts', branch, 'web');
    store.ensureBase('web/new-name.ts', renamed, 'web');
    await flush();
    expect(shows).toEqual(['web@HEAD:a.ts', 'web@abc1234:a.ts', 'web@abc1234:old-name.ts']);
    expect(store.getSnapshot().bases.get(baseKey('web/a.ts', branch, 'web'))?.content).toBe('abc1234:a.ts');
    store.release('web/a.ts', 'tab-1');
    expect([...store.getSnapshot().bases.keys()]).toEqual([baseKey('web/new-name.ts', renamed, 'web')]);
  });
});

describe('localDrafts', () => {
  it('keeps drafts per workspace and path, and reads anything else as none', () => {
    const storage = fakeStorage();
    const here = localDrafts('m1', '/repo', () => storage);
    const there = localDrafts('m1', '/other', () => storage);
    here.write('a.md', { draft: 'x', baseHash: 'h' });
    expect(here.read('a.md')).toEqual({ draft: 'x', baseHash: 'h' });
    expect(there.read('a.md')).toBeNull();
    storage.setItem(storage.key(0) ?? '', 'not json');
    expect(here.read('a.md')).toBeNull();
    storage.setItem(storage.key(0) ?? '', JSON.stringify({ draft: 1 }));
    expect(here.read('a.md')).toBeNull();
    here.remove('a.md');
    expect(storage.length).toBe(0);
  });

  it('survives a full storage', () => {
    const storage = fakeStorage();
    storage.setItem = () => {
      throw new Error('QuotaExceededError');
    };
    expect(() => localDrafts('m1', '/repo', () => storage).write('a.md', { draft: 'x', baseHash: null })).not.toThrow();
  });
});

describe('fileViewState', () => {
  it('reads as loading until the buffer is there, with no baseline before a diff', () => {
    const state = fileViewState(
      { path: 'a.ts', viewMode: 'edit', baseRef: null, preview: true },
      new Map(),
      new Map(),
    );
    expect(state).toMatchObject({ path: 'a.ts', loading: true, base: null, baseRef: 'HEAD', preview: true });
  });

  it('picks the baseline for the view’s revision', () => {
    const base = { loading: false, content: 'staged', error: null };
    const state = fileViewState(
      { path: 'a.ts', viewMode: 'diff', baseRef: 'index', preview: false, scrollLine: 12 },
      new Map(),
      new Map([[baseKey('a.ts', 'index'), base]]),
    );
    expect(state.base).toBe(base);
    expect(state.baseRef).toBe('index');
    expect(state.scrollLine).toBe(12);
  });
});
