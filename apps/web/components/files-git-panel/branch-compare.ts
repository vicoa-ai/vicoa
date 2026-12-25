/** A plain store (subscribe + immutable snapshot, like workspace-files.ts), one
 *  per repository folder, so it runs and tests without React. */

import type { CompareFile, GitCompareResult, GitDiffResult } from './rpc';
import { ConcurrencyQueue, diffKey } from './concurrency';
import type { DiffEntry } from './use-git-tab';
import { RpcError } from '@/lib/ws-client';

export interface BranchCompareSnapshot {
  loading: boolean;
  /** Why the last load failed; set beside an older `result` after a dropped
   *  connection. */
  error: string | null;
  result: GitCompareResult | null;
  /** Both keyed by {@link diffKey}, never staged. */
  diffs: ReadonlyMap<string, DiffEntry>;
  expanded: ReadonlySet<string>;
}

export interface BranchCompareRpc {
  compare(base: string | null): Promise<GitCompareResult>;
  diff(mergeBase: string, file: CompareFile, ignoreWhitespace: boolean): Promise<GitDiffResult>;
}

export const EMPTY_BRANCH_COMPARE: BranchCompareSnapshot = {
  loading: false,
  error: null,
  result: null,
  diffs: new Map(),
  expanded: new Set(),
};

const NOTHING_TO_COMPARE = new Set(['not_a_repo', 'no_commits', 'no_base', 'unknown_base', 'no_merge_base']);

function errorCode(err: unknown): string {
  return err instanceof RpcError ? err.code : 'unknown';
}

export class BranchCompare {
  private snap: BranchCompareSnapshot = EMPTY_BRANCH_COMPARE;
  private readonly listeners = new Set<() => void>();
  private readonly queue = new ConcurrencyQueue(6);
  private base: string | null = null;
  private ignoreWhitespace = false;
  /** The newest list load, and the newest load of each diff: an answer to an
   *  older one is dropped. */
  private listLoad = 0;
  private diffLoads = 0;
  private readonly diffLoad = new Map<string, number>();

  constructor(private readonly rpc: BranchCompareRpc) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): BranchCompareSnapshot => this.snap;

  private commit(patch: Partial<BranchCompareSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** `null` compares with the default branch; no argument, with the same base as
   *  before. */
  async load(base: string | null = this.base): Promise<void> {
    if (base !== this.base) {
      this.base = base;
      this.diffLoad.clear();
      this.commit({ ...EMPTY_BRANCH_COMPARE });
    }
    this.listLoad += 1;
    const load = this.listLoad;
    this.commit({ loading: true });
    try {
      const result = await this.rpc.compare(base);
      if (load !== this.listLoad) return;
      const listed = new Set(result.files.map((file) => diffKey(file.path, false)));
      this.commit({
        loading: false,
        error: null,
        result,
        expanded: new Set([...this.snap.expanded].filter((key) => listed.has(key))),
        // A closed diff may be out of date now; it loads again when opened.
        diffs: new Map([...this.snap.diffs].filter(([key]) => listed.has(key) && this.snap.expanded.has(key))),
      });
      this.loadOpenDiffs();
    } catch (err) {
      if (load !== this.listLoad) return;
      const error = errorCode(err);
      this.commit(
        NOTHING_TO_COMPARE.has(error) ? { ...EMPTY_BRANCH_COMPARE, error } : { loading: false, error },
      );
    }
  }

  setIgnoreWhitespace(on: boolean): void {
    if (on === this.ignoreWhitespace) return;
    this.ignoreWhitespace = on;
    this.commit({ diffs: new Map() });
    this.loadOpenDiffs();
  }

  toggle = (path: string): void => {
    const key = diffKey(path, false);
    const expanded = new Set(this.snap.expanded);
    if (expanded.delete(key)) {
      this.commit({ expanded });
      return;
    }
    expanded.add(key);
    this.commit({ expanded });
    if (!this.snap.diffs.has(key)) void this.loadDiff(path);
  };

  expandAll = (): void => {
    const files = this.snap.result?.files ?? [];
    this.commit({ expanded: new Set(files.map((file) => diffKey(file.path, false))) });
    for (const file of files) if (!this.snap.diffs.has(diffKey(file.path, false))) void this.loadDiff(file.path);
  };

  collapseAll = (): void => this.commit({ expanded: new Set() });

  private loadOpenDiffs(): void {
    for (const file of this.snap.result?.files ?? []) {
      if (this.snap.expanded.has(diffKey(file.path, false))) void this.loadDiff(file.path);
    }
  }

  private setDiff(key: string, entry: DiffEntry): void {
    this.commit({ diffs: new Map(this.snap.diffs).set(key, entry) });
  }

  private async loadDiff(path: string): Promise<void> {
    const { result } = this.snap;
    const file = result?.files.find((f) => f.path === path);
    if (!result || !file) return;
    const key = diffKey(path, false);
    this.diffLoads += 1;
    const load = this.diffLoads;
    this.diffLoad.set(key, load);
    const entry: DiffEntry = { key, path, staged: false, loading: false, result: null, error: null };
    if (!this.snap.diffs.get(key)?.result) this.setDiff(key, { ...entry, loading: true });
    const ignoreWhitespace = this.ignoreWhitespace;
    try {
      const diff = await this.queue.run(() => this.rpc.diff(result.merge_base, file, ignoreWhitespace));
      if (this.diffLoad.get(key) === load) this.setDiff(key, { ...entry, result: diff });
    } catch (err) {
      if (this.diffLoad.get(key) === load) this.setDiff(key, { ...entry, error: errorCode(err) });
    }
  }
}
