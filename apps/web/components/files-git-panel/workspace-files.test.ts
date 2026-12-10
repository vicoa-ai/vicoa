import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RpcError } from '@/lib/ws-client';
import type { ReadFileResult } from './rpc';
import {
  AUTOSAVE_MS,
  WorkspaceFiles,
  baseKey,
  fileViewState,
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

function env(overrides: Partial<WorkspaceFilesEnv> = {}): WorkspaceFilesEnv {
  return {
    pageHidden: () => false,
    onPageVisible: () => () => {},
    autosaveEnabled: () => false,
    ...overrides,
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

  it('shares one buffer between holders and drops it with the last one', async () => {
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
    store.release('a.ts', 'chat-1');
    expect(store.getSnapshot().buffers.has('a.ts')).toBe(true);
    store.release('a.ts', 'chat-2');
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

  it('loads diff baselines per revision and only once', async () => {
    const disk = fakeDisk({ 'a.ts': 'one', 'new.ts': 'fresh' });
    const shows: string[] = [];
    const store = new WorkspaceFiles(
      {
        ...disk.rpc,
        gitShowFile: async (path, ref) => {
          shows.push(`${ref}:${path}`);
          return disk.rpc.gitShowFile(path, ref);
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
