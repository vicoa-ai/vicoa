/**
 * Pure path helpers behind the project-first new-session picker
 * (plans/todos/project-first-picker-and-sidebar.md §5a).
 *
 * The new-session `directory` is any folder inside a project — its root or a
 * subfolder — and never a worktree path. These helpers resolve such a folder
 * to the DB project it belongs to (longest linked-directory prefix on the
 * selected machine), split off the part below the root, and carry that part
 * into a worktree at spawn. Mirrored on mobile in `project_paths.dart`.
 */

import { projectRoleAtLeast, type MachineSummary, type ProjectResponse } from '@/lib/backend-api';
import { sameGitRemote } from '@/lib/git-remote';
import { toAbsolutePath } from '@/lib/utils';

/** Trailing slashes dropped (the root `/` kept), `~` expanded when the home
 * dir is known — the one form every comparison below is made in. */
export function canonicalPath(path: string, homeDir?: string | null): string {
  const expanded = toAbsolutePath(path.trim(), homeDir) ?? path.trim();
  if (expanded.length > 1) return expanded.replace(/\/+$/, '');
  return expanded;
}

/** `path` with a leading `homeDir` written as `~`, trailing slashes dropped —
 * the form wrappers report folders in and links are stored in, so a folder
 * picked as `/Users/nick/app` reads like the rest. As is outside the home, or
 * when the home is unknown. */
export function tildePath(path: string, homeDir?: string | null): string {
  const trimmed = canonicalPath(path);
  if (!homeDir) return trimmed;
  const below = relativeSubpath(trimmed, homeDir, homeDir);
  if (below === null) return trimmed;
  return below ? `~/${below}` : '~';
}

/** Last path segment — the folder's own name. */
export function pathBasename(path: string): string {
  const parts = path.replace(/\/+$/, '').split('/').filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/**
 * The part of `directory` below `root`: `''` when they are the same folder,
 * `apps/web` for `<root>/apps/web`, `null` when `directory` is not inside
 * `root` at all. Compared on a path boundary (`/a/b` is not inside `/a/bc`).
 */
export function relativeSubpath(
  directory: string,
  root: string,
  homeDir?: string | null,
): string | null {
  const dir = canonicalPath(directory, homeDir);
  const base = canonicalPath(root, homeDir);
  if (dir === base) return '';
  const prefix = base === '/' ? '/' : `${base}/`;
  if (!dir.startsWith(prefix)) return null;
  return dir.slice(prefix.length);
}

/** `base` + `subpath`, with no doubled or dangling slashes. */
export function joinSubpath(base: string, subpath: string): string {
  const trimmedBase = base.length > 1 ? base.replace(/\/+$/, '') : base;
  const trimmedSub = subpath.replace(/^\/+/, '');
  if (!trimmedSub) return trimmedBase;
  return trimmedBase === '/' ? `/${trimmedSub}` : `${trimmedBase}/${trimmedSub}`;
}

export interface ProjectDirectoryMatch {
  project: ProjectResponse;
  /** The project's linked folder on this machine, as stored. */
  root: string;
  /** `directory` below `root` (`''` when `directory` is the root itself). */
  subpath: string;
}

/**
 * Whether the backend files the caller's own sessions into `project`: their
 * own projects and their team's always, a project someone else shared with
 * them only once they follow it ("Add to sidebar"). Mirrors the session
 * matcher (`shared/database/project_matching.py`), so the picker never shows
 * a project the session would not land in.
 */
export function takesMySessions(project: ProjectResponse): boolean {
  return project.owner == null || project.is_team_member === true || project.followed === true;
}

/**
 * The project `directory` belongs to on `machineId`: the project whose linked
 * folder on that machine is the longest prefix of `directory`. `null` when no
 * project claims it — a freshly typed folder; the backend mints a project for
 * it on the first spawn.
 */
export function resolveProjectForDirectory(
  directory: string,
  machineId: string,
  projects: readonly ProjectResponse[],
  homeDir?: string | null,
): ProjectDirectoryMatch | null {
  if (!directory.trim() || !machineId) return null;
  let best: ProjectDirectoryMatch | null = null;
  for (const project of projects) {
    if (!takesMySessions(project)) continue;
    for (const link of project.directories) {
      if (link.machine_id !== machineId) continue;
      const subpath = relativeSubpath(directory, link.local_path, homeDir);
      if (subpath === null) continue;
      if (best === null || link.local_path.length > best.root.length) {
        best = { project, root: link.local_path, subpath };
      }
    }
  }
  return best;
}

/** The fields of a session `newProjectFolder` reads. */
export interface SessionFolderFields {
  machine_id?: string | null;
  project?: string | null;
  home_dir?: string | null;
  instance_metadata?: { repo_root?: string | null; [key: string]: unknown } | null;
}

/**
 * The folder a session's Project menu offers to make a project of its own
 * ("New project “scratch”"), or `null` to leave the entry out. It is the
 * folder the backend names a fresh project after: the repo root for a git
 * session, else its working folder. Null when the session has no machine
 * (someone else's, or registered before its daemon), the folder is the home
 * folder or `/` (the backend never mints those), a project is already linked
 * on that machine at the folder or inside it (then it is a choice already, or
 * the repo is split into subfolder projects), or a project carries the
 * session's git remote (its next session lands there by identity anyway).
 * Archived projects count: the backend re-matches them rather than duplicate.
 */
export function newProjectFolder(
  session: SessionFolderFields,
  projects: readonly ProjectResponse[],
): string | null {
  const machineId = session.machine_id;
  const folder = (session.instance_metadata?.repo_root || session.project)?.trim();
  if (!machineId || !folder) return null;
  const home = session.home_dir;
  const canonical = canonicalPath(folder, home);
  if (
    canonical === '~' ||
    canonical === '/' ||
    (home && canonical === canonicalPath(home)) ||
    !pathBasename(canonical)
  ) {
    return null;
  }
  const remote = session.instance_metadata?.git_remote_url;
  for (const project of projects) {
    if (!takesMySessions(project)) continue;
    if (
      typeof remote === 'string' &&
      sameGitRemote(project.git_remote_url, remote, project.git_remote_key)
    ) {
      return null;
    }
    for (const link of project.directories) {
      if (link.machine_id !== machineId) continue;
      if (relativeSubpath(link.local_path, folder, home) !== null) return null;
    }
  }
  return folder;
}

/** The picker's order: the user's drag order first (`position`, from the
 * sidebar), then newest activity, then name — the backend's own list order. */
function comparePickerProjects(a: ProjectResponse, b: ProjectResponse): number {
  const pa = a.position ?? null;
  const pb = b.position ?? null;
  if (pa !== null && pb !== null) return pa - pb;
  if (pa !== null) return -1;
  if (pb !== null) return 1;
  const at = a.last_activity_at ?? '';
  const bt = b.last_activity_at ?? '';
  if (at !== bt) return at > bt ? -1 : 1;
  return a.name.localeCompare(b.name);
}

/** The projects linked to a folder on `machineId` (the picker's list), each
 * with that folder, in the picker's order. */
export function projectsOnMachine(
  projects: readonly ProjectResponse[],
  machineId: string,
): { project: ProjectResponse; path: string }[] {
  const rows: { project: ProjectResponse; path: string }[] = [];
  for (const project of projects) {
    if (project.is_archived || !takesMySessions(project)) continue;
    const link = project.directories.find((d) => d.machine_id === machineId);
    if (link) rows.push({ project, path: link.local_path });
  }
  return rows.sort((a, b) => comparePickerProjects(a.project, b.project));
}

/**
 * Whether the caller may link a folder on their own machine to `project`:
 * always for their own, `editor` or above on one shared with them — what
 * `PUT /projects/{id}/directories` asks for.
 */
export function canLinkMyFolder(project: ProjectResponse): boolean {
  return project.owner == null || projectRoleAtLeast(project.role, 'editor');
}

/**
 * The picker's "Project not set up" list: projects that would take my
 * sessions and that I may link, but that have no folder on `machineId` yet —
 * typically every project, on a machine that just connected. In the picker's
 * order, so a project keeps its place when it moves up into the linked list.
 */
export function projectsNotOnMachine(
  projects: readonly ProjectResponse[],
  machineId: string,
): ProjectResponse[] {
  return projects
    .filter(
      (project) =>
        !project.is_archived &&
        takesMySessions(project) &&
        canLinkMyFolder(project) &&
        !project.directories.some((d) => d.machine_id === machineId),
    )
    .sort(comparePickerProjects);
}

/** What an empty picker's label asks for. With no project to list, the folder
 * picked becomes the first one. */
export function pickerAsksFor(
  projects: readonly ProjectResponse[] | undefined,
  machineId: string | null,
): 'project' | 'folder' {
  if (!projects || !machineId) return 'project';
  const listed =
    projectsOnMachine(projects, machineId).length + projectsNotOnMachine(projects, machineId).length;
  return listed > 0 ? 'project' : 'folder';
}

/** Where a session in a project starts when only the project is named. */
export type ProjectMachineChoice =
  /** Set up on this online machine: start in its folder there. */
  | { kind: 'linked'; machineId: string; path: string }
  /** Set up on no online machine: ask where it lives on this one. */
  | { kind: 'set-up'; machineId: string }
  /** Set up only on offline machines: point at one, so the composer says
   * why nothing can start. */
  | { kind: 'offline'; machineId: string; path: string };

/**
 * The machine a session in `project` starts on when the user named only the
 * project: the sidebar's project "+", a task, a `?projectId=` link. A machine
 * where the project is set up and that is online wins, so nobody is asked
 * where a project lives while one of their machines already has it; the
 * first such machine in `preferred` (the caller's order, e.g. this computer,
 * then the project's newest session's machine, then the selected one), else
 * in `machines` order. With none, the first online machine in that same order
 * is the one to set it up on (when the user may link a folder), and failing
 * that an offline machine that has it. Null when there is nowhere to go.
 */
export function pickProjectMachine(
  project: ProjectResponse,
  machines: readonly { machine_id: string; online: boolean }[],
  preferred: readonly (string | null | undefined)[],
): ProjectMachineChoice | null {
  const online = new Set(machines.filter((m) => m.online).map((m) => m.machine_id));
  const known = new Set(machines.map((m) => m.machine_id));
  const order = [...preferred, ...machines.map((m) => m.machine_id)].filter(
    (id): id is string => !!id && known.has(id),
  );
  const linkOn = (id: string) => project.directories.find((d) => d.machine_id === id);

  for (const id of order) {
    const link = linkOn(id);
    if (link && online.has(id)) return { kind: 'linked', machineId: id, path: link.local_path };
  }
  if (canLinkMyFolder(project)) {
    const target = order.find((id) => online.has(id));
    if (target) return { kind: 'set-up', machineId: target };
  }
  for (const id of order) {
    const link = linkOn(id);
    if (link) return { kind: 'offline', machineId: id, path: link.local_path };
  }
  return null;
}

/** `C:\…`, `C:/…` or a `\\server` share: a Windows path, which never carries
 * over to another machine's filesystem as written. */
export function isWindowsPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');
}

/**
 * Where `project` probably lives on `machineId`, judged from its folder on
 * the user's other machines — the "Set up" field's starting value. A
 * `~/…` folder carries over as written, and an absolute one under that
 * machine's home is rewritten to `~/…`, since people tend to keep the same
 * layout under their home on every machine. Failing that, an absolute folder
 * outside the home (`/srv/app`) as written. Null when the project has no
 * folder anywhere else, or only Windows ones.
 */
export function suggestedProjectLocation(
  project: ProjectResponse,
  machineId: string,
  machines: readonly Pick<MachineSummary, 'machine_id' | 'home_dir'>[],
): string | null {
  let fallback: string | null = null;
  for (const link of project.directories) {
    if (link.machine_id === machineId) continue;
    const path = link.local_path.trim();
    if (!path || isWindowsPath(path)) continue;
    if (path === '~' || path.startsWith('~/')) return canonicalPath(path);
    const home = machines.find((m) => m.machine_id === link.machine_id)?.home_dir;
    if (home && !isWindowsPath(home)) {
      const below = relativeSubpath(path, home);
      if (below) return `~/${below}`;
      // The home itself says nothing about where the project is here.
      if (below === '') continue;
    }
    if (fallback === null && path.startsWith('/')) fallback = canonicalPath(path);
  }
  return fallback;
}

/**
 * Chip label for the picker: the project's name, with the subfolder when the
 * directory sits below the root (`vicoa · apps/web`); the folder's own name
 * when no project claims it yet.
 */
export function directoryChipLabel(
  directory: string,
  match: ProjectDirectoryMatch | null,
): string {
  if (!directory.trim()) return '';
  if (match === null) return pathBasename(directory);
  return match.subpath ? `${match.project.name} · ${match.subpath}` : match.project.name;
}
