import type { GitRepo } from './rpc';

/** Git names a file from its repository's root, the Files tree and the open tabs
 *  from the workspace's folder. `repo` is the repository's path from that folder,
 *  `''` for the folder itself. */
export function workspacePath(repo: string, path: string): string {
  return repo ? `${repo}/${path}` : path;
}

export function repoPath(repo: string, path: string): string {
  return repo && path.startsWith(`${repo}/`) ? path.slice(repo.length + 1) : path;
}

export function innermostRepoPath(repos: readonly GitRepo[] | null, path: string): string {
  let found = '';
  for (const repo of repos ?? []) {
    if (repo.path.length > found.length && path.startsWith(`${repo.path}/`)) found = repo.path;
  }
  return found;
}

/** Until the list is known, the chosen one is taken on trust, so a reload doesn't
 *  start on another repository first. */
export function shownRepo(repos: readonly GitRepo[] | null, chosen: string | null): string {
  if (repos === null) return chosen ?? '';
  if (chosen !== null && repos.some((r) => r.path === chosen)) return chosen;
  if (repos.some((r) => r.path === '')) return '';
  return repos[0]?.path ?? '';
}
