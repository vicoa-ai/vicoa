'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { submoduleCwd } from '@/components/files-git-panel/concurrency';
import { shownRepo } from '@/components/files-git-panel/git-repos';
import type { GitRepo } from '@/components/files-git-panel/rpc';
import type { BranchCompare } from '@/components/files-git-panel/branch-compare';
import { useBranchCompare } from '@/components/files-git-panel/use-branch-compare';
import { useCommits } from '@/components/files-git-panel/use-commits';
import { useGitRepos } from '@/components/files-git-panel/use-git-repos';
import { useGitTab, type UseGitTabApi } from '@/components/files-git-panel/use-git-tab';
import {
  DEFAULT_GIT_VIEW,
  loadGitView,
  saveGitView,
  withBase,
  type ChangesView,
  type GitView,
} from '@/lib/workspace/git-view';

export interface WorkspaceRepo {
  /** Null until known. */
  repos: GitRepo[] | null;
  /** The one shown, as its folder from the workspace's (`''` for its own),
   *  and that folder on the machine. */
  repo: string;
  cwd: string | null;
  setRepo: (repo: string) => void;
  refreshRepos: () => void;
  view: ChangesView;
  setView: (view: ChangesView) => void;
  /** Full ref; null for the default branch. */
  base: string | null;
  setBase: (base: string | null) => void;
  compare: BranchCompare | null;
}

export interface WorkspaceGit {
  git: UseGitTabApi;
  commits: ReturnType<typeof useCommits>;
  repo: WorkspaceRepo;
  refresh: () => void;
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null; // Storage blocked: the choices last until the page goes.
  }
}

/** `machineId` and `cwd` are null while nothing on screen needs git; `comparing`
 *  is whether a Changes tab is open. */
export function useWorkspaceGit(args: {
  machineId: string | null;
  cwd: string | null;
  workspaceKey: string | null;
  comparing: boolean;
}): WorkspaceGit {
  const { machineId, cwd, workspaceKey, comparing } = args;

  // Read after mount, and nothing is asked of git before that: the first
  // question is then about the repository last shown.
  const [stored, setStored] = useState<{ key: string | null; view: GitView } | null>(null);
  useEffect(() => {
    const store = storage();
    setStored({ key: workspaceKey, view: workspaceKey && store ? loadGitView(store, workspaceKey) : DEFAULT_GIT_VIEW });
  }, [workspaceKey]);
  const chosen = stored?.key === workspaceKey ? stored.view : null;
  const change = useCallback(
    (next: (view: GitView) => GitView) => {
      setStored((prev) => {
        if (prev?.key !== workspaceKey) return prev;
        const view = next(prev.view);
        const store = storage();
        if (workspaceKey && store) saveGitView(store, workspaceKey, view);
        return { key: workspaceKey, view };
      });
    },
    [workspaceKey],
  );

  const { repos, refresh: refreshRepos } = useGitRepos({ machineId, cwd });
  const repo = shownRepo(repos, chosen?.repo ?? null);
  const repoCwd = cwd !== null && chosen !== null ? (repo ? submoduleCwd(cwd, repo) : cwd) : null;
  const gitMachineId = repoCwd === null ? null : machineId;
  const git = useGitTab({ machineId: gitMachineId, cwd: repoCwd });
  const commits = useCommits({ machineId: gitMachineId, cwd: repoCwd });

  const view = chosen?.view ?? 'uncommitted';
  const base = chosen?.bases[repo] ?? null;
  const active = comparing && view === 'branch';
  const compare = useBranchCompare({
    machineId: gitMachineId,
    cwd: repoCwd,
    active,
    base,
    ignoreWhitespace: git.hideWhitespace,
  });

  const setRepo = useCallback((next: string) => change((v) => ({ ...v, repo: next })), [change]);
  const setView = useCallback((next: ChangesView) => change((v) => ({ ...v, view: next })), [change]);
  const setBase = useCallback((next: string | null) => change((v) => withBase(v, repo, next)), [change, repo]);
  const refresh = useCallback(() => {
    git.refresh();
    commits.refresh();
    if (active) void compare?.load();
  }, [git, commits, active, compare]);

  const shown = useMemo<WorkspaceRepo>(
    () => ({
      repos,
      repo,
      cwd: repoCwd,
      setRepo,
      refreshRepos,
      view,
      setView,
      base,
      setBase,
      compare,
    }),
    [repos, repo, repoCwd, setRepo, refreshRepos, view, setView, base, setBase, compare],
  );
  return { git, commits, repo: shown, refresh };
}
