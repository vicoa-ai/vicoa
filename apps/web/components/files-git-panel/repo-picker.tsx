'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FolderGit2 } from 'lucide-react';
import { ConcurrencyQueue, submoduleCwd } from './concurrency';
import { rpcGitStatus, type GitRepo } from './rpc';
import { PickerButton, SearchPicker } from './search-picker';

const SEARCH_FROM = 8;

/** Each row says how many files changed there, so the repository the agent
 *  worked in can be told apart. */
export function RepoPicker({
  machineId,
  workspaceCwd,
  repos,
  selected,
  onChange,
  refreshRepos,
}: {
  machineId: string | null;
  workspaceCwd: string | null;
  repos: readonly GitRepo[];
  selected: string;
  onChange: (repo: string) => void;
  refreshRepos: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(new Map());
  const loadRef = useRef(0);
  const reposRef = useRef(repos);
  reposRef.current = repos;

  const countChanges = useCallback(async () => {
    if (!machineId || !workspaceCwd) return;
    loadRef.current += 1;
    const load = loadRef.current;
    const queue = new ConcurrencyQueue(4);
    await Promise.all(
      reposRef.current.map(async (repo) => {
        try {
          const status = await queue.run(() => rpcGitStatus(machineId, repo.path ? submoduleCwd(workspaceCwd, repo.path) : workspaceCwd));
          if (load !== loadRef.current) return;
          // A repository inside this one is listed as an untracked folder, and
          // has a row of its own here.
          const untracked = status.untracked.filter((entry) => !entry.path.endsWith('/'));
          const changed = new Set([...status.staged, ...status.unstaged, ...untracked].map((entry) => entry.path));
          setCounts((prev) => new Map(prev).set(repo.path, changed.size));
        } catch {
          // The row then just has no count; opening the repository says why.
        }
      }),
    );
  }, [machineId, workspaceCwd]);
  useEffect(() => {
    if (open) void countChanges();
  }, [open, countChanges, repos]);

  const groups = useMemo(
    () => [
      {
        items: repos.map((repo) => {
          const count = counts.get(repo.path) ?? 0;
          return {
            id: repo.path,
            label: repo.path || repo.name,
            detail: repo.branch,
            title: `${repo.path || repo.name}\n${repo.branch}`,
            trailing:
              count > 0 ? (
                <span title={`${count} uncommitted`} className="flex-shrink-0 text-[11px] tabular-nums text-muted-foreground">
                  {count}
                </span>
              ) : undefined,
          };
        }),
      },
    ],
    [repos, counts],
  );
  const shown = repos.find((repo) => repo.path === selected);
  return (
    <SearchPicker
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) refreshRepos();
      }}
      groups={groups}
      selected={selected}
      onSelect={onChange}
      search={repos.length >= SEARCH_FROM ? 'Search repositories' : undefined}
      emptyText="No repositories"
      trigger={
        <PickerButton title={`Repository: ${shown?.path || shown?.name || ''}`} className="max-w-[45%] flex-shrink-0">
          <FolderGit2 className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate">{shown?.name ?? 'Repository'}</span>
        </PickerButton>
      }
    />
  );
}
