/**
 * New-session worktree selection logic for the web dashboard. Mirrors the
 * mobile `worktree_selection.dart`. Pure functions — unit-tested in
 * `worktree-selection.test.ts`.
 *
 * See the daemon side in vicoa-backend `rpc/worktree_*.py` and the plan
 * `plans/todos/vicoa-app-worktree.md`.
 */

import type { PersistedWorktree } from '@/lib/agent-catalog';
import { isWindowsPath, joinSubpath } from '@/lib/project-paths';
import { toAbsolutePath } from '@/lib/utils';

/** How a new session relates to a git worktree. */
export type WorktreeMode = 'none' | 'new' | 'existing';

export type WorktreeChoice =
  | { mode: 'none' | 'new'; path: null; branch: null }
  | { mode: 'existing'; path: string; branch: string | null };

/** The last pick, where it still applies: "New worktree" is a way of working, so
 *  it holds in every project; an existing worktree belongs to one repo, so only
 *  in the folder it was picked in. */
export function rememberedWorktree(
  last: PersistedWorktree | undefined,
  machineId: string,
  directory: string,
): WorktreeChoice {
  if (last?.mode === 'new' && directory) return { mode: 'new', path: null, branch: null };
  if (
    last?.mode === 'existing' &&
    last.path &&
    last.machineId === machineId &&
    last.directory === directory
  ) {
    return { mode: 'existing', path: last.path, branch: last.branch };
  }
  return { mode: 'none', path: null, branch: null };
}

type MetadataShape = {
  metadata?: Record<string, unknown> | null;
  machine_metadata?: Record<string, unknown> | null;
};

/** The daemon's advertised `metadata.capabilities`, unvalidated. */
export function readCapabilities(machine: MetadataShape | null | undefined): unknown {
  if (!machine) return undefined;
  const meta = machine.metadata ?? machine.machine_metadata;
  if (!meta || typeof meta !== 'object') return undefined;
  return (meta as Record<string, unknown>).capabilities;
}

/**
 * Whether the machine's daemon advertises git-worktree support via
 * `metadata.capabilities`. Unlike agent availability, a MISSING capability
 * reads as UNsupported (an old daemon silently ignores the spawn-session
 * `worktree` param), so the UI hides the option unless it's explicitly there.
 */
export function machineSupportsWorktree(
  machine: MetadataShape | null | undefined,
): boolean {
  const caps = readCapabilities(machine);
  return Array.isArray(caps) && caps.some((c) => String(c) === 'worktree');
}

/**
 * Whether the daemon honours `worktree.name` on spawn and serves the
 * `git-worktree-check-name` RPC. Gated separately from `worktree`: an old
 * daemon drops the unknown `name` silently and spawns a random slug, so
 * offering the field against one would hand the user a different name than
 * they typed.
 */
export function machineSupportsWorktreeName(
  machine: MetadataShape | null | undefined,
): boolean {
  const caps = readCapabilities(machine);
  return Array.isArray(caps) && caps.some((c) => String(c) === 'worktree-name');
}

/**
 * Instant client-side verdict on a typed worktree name — the common
 * `git check-ref-format --branch` rules, so obvious mistakes are flagged as
 * the user types without a daemon round trip. Returns a short reason, or
 * null when the name passes. The daemon (`git-worktree-check-name`) stays the
 * authority: it runs git's real check and knows what's taken.
 */
export function validateWorktreeName(name: string): string | null {
  const n = name.trim();
  if (!n) return null; // blank = random name, always fine
  if (/\s/.test(n)) return 'No spaces';
  if (/[~^:?*[\\\u0000-\u001f\u007f]/.test(n)) return 'No ~ ^ : ? * [ or \\';
  if (n.startsWith('-')) return "Can't start with -";
  if (n.includes('..') || n.includes('@{') || n === '@') return 'No .. or @{';
  if (n.endsWith('.')) return "Can't end with .";
  // `feat/login` is a fine branch (nested middle dir); each segment must
  // still be non-empty, not dot-led, and not end in `.lock`.
  const parts = n.split('/');
  if (parts.some((part) => !part || part.startsWith('.') || part.endsWith('.lock'))) {
    return 'Bad path segment (empty, leading . or .lock)';
  }
  return null;
}

export interface WorktreeSpawn {
  directory: string;
  /** The spawn-session `worktree` param, or undefined for a plain spawn. */
  worktree: { new: true; name?: string } | undefined;
}

/**
 * Map a worktree selection onto spawn-session args. `baseDirectory` is the
 * folder the user picked — the repo root or a subfolder of it (a monorepo
 * session at `repo/apps/web`); `subpath` is that folder's part below the
 * root (`''` at the root). `new` sends the folder as-is (the daemon forks the
 * whole repo off its HEAD, on `newWorktreeName` when the user picked one, else
 * a random slug, and starts the agent at the same subfolder inside the new
 * checkout); `existing` starts at the selected worktree — at the same
 * subfolder inside it, so the checkout and the folder stay orthogonal;
 * `none` is a plain spawn. A stale `existing` selection with no path falls
 * back to the base directory.
 */
export function resolveWorktreeSpawn({
  mode,
  baseDirectory,
  subpath = '',
  selectedWorktreePath,
  newWorktreeName,
}: {
  mode: WorktreeMode;
  baseDirectory: string;
  subpath?: string;
  selectedWorktreePath?: string | null;
  newWorktreeName?: string | null;
}): WorktreeSpawn {
  switch (mode) {
    case 'new': {
      const name = newWorktreeName?.trim();
      return {
        directory: baseDirectory,
        worktree: name ? { new: true, name } : { new: true },
      };
    }
    case 'existing':
      return {
        directory: selectedWorktreePath
          ? joinSubpath(selectedWorktreePath, subpath)
          : baseDirectory,
        worktree: undefined,
      };
    case 'none':
    default:
      return { directory: baseDirectory, worktree: undefined };
  }
}

/**
 * The repo root a new worktree's setup commands were read from (`repo_root` in
 * the `spawn-session` result), which is what the daemon keys an approval on.
 * Falls back to `directory`, where the session started, for a daemon that
 * sends none.
 */
export function worktreeSourceRepo(
  result: Record<string, unknown>,
  directory: string,
  homeDir: string | null | undefined,
): string {
  const repoRoot = typeof result.repo_root === 'string' ? result.repo_root : null;
  // Expanded here: the daemon shortens by prefix, so `/home/ada-work/app` can
  // arrive as `~-work/app`, which it can't expand itself.
  return toAbsolutePath(repoRoot, homeDir) ?? directory;
}

/**
 * Whether `path` looks like a vicoa-managed worktree (under
 * `~/vicoa/workspaces/`). A heuristic for "should we offer removal" — the
 * daemon re-validates on remove.
 */
export function isManagedWorktreePath(path: string): boolean {
  return comparableFolderPath(path).includes('/vicoa/workspaces/');
}

/** A Windows path (`isWindowsPath`), or a folder under the home as a Windows
 *  daemon reports it (`~\…`). */
export function isWindowsFolder(path: string): boolean {
  return path.startsWith('~\\') || isWindowsPath(path);
}

/** `path` in the form folders are compared in: a Windows folder (the daemon's
 *  `D:\work\app`, git's `D:/work/app`) as `d:/work/app`; any other path as
 *  written, since there a `\` is part of a name. */
export function comparableFolderPath(path: string): string {
  if (!isWindowsFolder(path)) return path;
  const slashed = path.replace(/\\/g, '/');
  return /^[A-Za-z]:/.test(slashed) ? slashed[0].toLowerCase() + slashed.slice(1) : slashed;
}
