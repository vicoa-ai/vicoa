'use client';

import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { BranchCompare, EMPTY_BRANCH_COMPARE, type BranchCompareSnapshot } from './branch-compare';
import { rpcGitCompare, rpcGitCompareDiff } from './rpc';

const noop = () => () => {};
const empty = () => EMPTY_BRANCH_COMPARE;

/** Loads each time `active` turns on, so nothing runs while the view isn't shown. */
export function useBranchCompare(args: {
  machineId: string | null;
  cwd: string | null;
  active: boolean;
  base: string | null;
  ignoreWhitespace: boolean;
}): BranchCompare | null {
  const { machineId, cwd, active, base, ignoreWhitespace } = args;
  const store = useMemo(
    () =>
      machineId && cwd
        ? new BranchCompare({
            compare: (against) => rpcGitCompare(machineId, cwd, against),
            diff: (mergeBase, file, ignore) => rpcGitCompareDiff(machineId, cwd, mergeBase, file, ignore),
          })
        : null,
    [machineId, cwd],
  );
  useEffect(() => store?.setIgnoreWhitespace(ignoreWhitespace), [store, ignoreWhitespace]);
  useEffect(() => {
    if (active) void store?.load(base);
  }, [store, active, base]);
  return store;
}

/** For the component that draws it: each diff that arrives is a new snapshot,
 *  which the rest of the workspace has no use for. */
export function useBranchCompareSnapshot(store: BranchCompare | null): BranchCompareSnapshot {
  return useSyncExternalStore(store?.subscribe ?? noop, store?.getSnapshot ?? empty, empty);
}
