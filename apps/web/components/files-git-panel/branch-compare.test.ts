import { describe, expect, it, vi } from 'vitest';
import { RpcError } from '@/lib/ws-client';
import { BranchCompare, type BranchCompareRpc } from './branch-compare';
import { diffKey } from './concurrency';
import type { CompareFile, GitCompareResult, GitDiffResult } from './rpc';

const file = (path: string): CompareFile => ({ path, status: 'M', additions: 1, deletions: 0 });

function compared(paths: string[], mergeBase = 'aaa1'): GitCompareResult {
  return {
    base: 'refs/remotes/origin/main',
    base_name: 'origin/main',
    merge_base: mergeBase,
    ahead: 1,
    behind: 0,
    files: paths.map(file),
  };
}

const diffOf = (path: string, size: number): GitDiffResult => ({ path, hunks: [], is_binary: false, truncated: false, size });

function held<T>() {
  const calls: Array<{ resolve: (value: T) => void; reject: (err: unknown) => void }> = [];
  const next = () => new Promise<T>((resolve, reject) => calls.push({ resolve, reject }));
  return { calls, next };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function storeWith(rpc: Partial<BranchCompareRpc>): BranchCompare {
  return new BranchCompare({
    compare: async () => compared(['a.ts', 'b.ts']),
    diff: async (_base, f) => diffOf(f.path, 1),
    ...rpc,
  });
}

describe('BranchCompare', () => {
  it('drops the answer for a branch no longer compared with', async () => {
    const lists = held<GitCompareResult>();
    const store = storeWith({ compare: lists.next });
    void store.load('refs/heads/old');
    void store.load('refs/heads/new');
    lists.calls[1].resolve(compared(['new.ts']));
    await flush();
    lists.calls[0].resolve(compared(['old.ts']));
    await flush();
    expect(store.getSnapshot().result?.files.map((f) => f.path)).toEqual(['new.ts']);
    expect(store.getSnapshot().loading).toBe(false);
  });

  it('keeps the list on screen while it reloads, and the open diffs of files still in it', async () => {
    const lists = held<GitCompareResult>();
    const diff = vi.fn(async (base: string, f: CompareFile) => diffOf(f.path, base === 'aaa1' ? 1 : 2));
    const store = storeWith({ compare: lists.next, diff });
    void store.load(null);
    lists.calls[0].resolve(compared(['a.ts', 'b.ts']));
    await flush();
    store.toggle('a.ts');
    store.toggle('b.ts');
    await flush();

    void store.load();
    expect(store.getSnapshot().result?.files).toHaveLength(2);
    lists.calls[1].resolve(compared(['a.ts', 'c.ts'], 'bbb2'));
    await flush();
    const snap = store.getSnapshot();
    expect([...snap.expanded]).toEqual([diffKey('a.ts', false)]);
    expect([...snap.diffs.keys()]).toEqual([diffKey('a.ts', false)]);
    expect(snap.diffs.get(diffKey('a.ts', false))?.result?.size).toBe(2);
    expect(diff).toHaveBeenLastCalledWith('bbb2', file('a.ts'), false);
  });

  it('starts over with another base', async () => {
    const store = storeWith({});
    await store.load(null);
    store.toggle('a.ts');
    void store.load('refs/heads/develop');
    expect(store.getSnapshot()).toMatchObject({ result: null, loading: true });
    expect(store.getSnapshot().expanded.size).toBe(0);
  });

  it('keeps the list through a dropped connection, not when there is nothing to compare', async () => {
    const answers = [
      async () => compared(['a.ts']),
      async () => Promise.reject(new RpcError('timeout')),
      async () => Promise.reject(new RpcError('unknown_base')),
    ];
    const store = storeWith({ compare: () => (answers.shift() ?? (async () => compared([])))() });
    await store.load(null);
    await store.load();
    expect(store.getSnapshot()).toMatchObject({ error: 'timeout', loading: false });
    expect(store.getSnapshot().result?.files).toHaveLength(1);
    await store.load();
    expect(store.getSnapshot()).toMatchObject({ error: 'unknown_base', result: null });
  });

  it('loads open diffs again when whitespace starts to count differently', async () => {
    const diffs = held<GitDiffResult>();
    const asked: boolean[] = [];
    const store = storeWith({
      diff: (_base, _file, ignoreWhitespace) => {
        asked.push(ignoreWhitespace);
        return diffs.next();
      },
    });
    await store.load(null);
    store.toggle('a.ts');
    await flush();
    store.setIgnoreWhitespace(true);
    await flush();
    diffs.calls[1].resolve(diffOf('a.ts', 2));
    diffs.calls[0].resolve(diffOf('a.ts', 1));
    await flush();
    expect(asked).toEqual([false, true]);
    expect(store.getSnapshot().diffs.get(diffKey('a.ts', false))?.result?.size).toBe(2);
  });

  it('opens and closes every file', async () => {
    const store = storeWith({});
    await store.load(null);
    store.expandAll();
    await flush();
    expect(store.getSnapshot().expanded.size).toBe(2);
    expect([...store.getSnapshot().diffs.values()].every((d) => d.result !== null)).toBe(true);
    store.collapseAll();
    expect(store.getSnapshot().expanded.size).toBe(0);
  });
});
