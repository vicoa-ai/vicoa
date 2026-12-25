'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RpcError } from '@/lib/ws-client';
import { baseChoices } from './base-choices';
import { rpcGitBranches, type GitBranchesResult } from './rpc';
import { PickerButton, SearchPicker } from './search-picker';

export function BasePicker({
  machineId,
  cwd,
  base,
  baseName,
  currentBranch,
  onChange,
}: {
  machineId: string | null;
  cwd: string | null;
  /** Full ref; null for the default branch. */
  base: string | null;
  /** Null until known. */
  baseName: string | null;
  currentBranch: string | null;
  onChange: (base: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [listed, setListed] = useState<GitBranchesResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(0);

  const load = useCallback(async () => {
    if (!machineId || !cwd) return;
    loadRef.current += 1;
    const load = loadRef.current;
    setError(null);
    try {
      const result = await rpcGitBranches(machineId, cwd);
      if (load === loadRef.current) setListed(result);
    } catch (err) {
      if (load !== loadRef.current) return;
      setError(
        err instanceof RpcError && err.code === 'no_handler'
          ? 'Update the daemon on this machine to pick a branch.'
          : "Couldn't load branches",
      );
    }
  }, [machineId, cwd]);
  useEffect(() => {
    setListed(null);
    loadRef.current += 1;
  }, [machineId, cwd]);
  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const groups = useMemo(() => (listed ? baseChoices(listed, currentBranch) : []), [listed, currentBranch]);
  return (
    <SearchPicker
      open={open}
      onOpenChange={setOpen}
      align="end"
      groups={groups}
      selected={base ?? listed?.default_base ?? null}
      onSelect={(ref) => onChange(ref === listed?.default_base ? null : ref)}
      loading={listed === null}
      error={listed ? null : error}
      search="Search branches"
      emptyText="No other branches"
      trigger={
        <PickerButton title="Choose the branch to compare with">
          <span className="flex-shrink-0 text-muted-foreground">vs</span>
          <span className="min-w-0 truncate font-mono">{baseName ?? 'pick a branch'}</span>
        </PickerButton>
      }
    />
  );
}
