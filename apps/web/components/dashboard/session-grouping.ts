import {
  projectRoleAtLeast,
  type AgentInstanceResponse,
  type MachineSummary,
  type ProjectResponse,
} from '@/lib/backend-api';
import { isOwnTeamProject } from '@/lib/shared-with-me';
import { comparableFolderPath, isManagedWorktreePath, isWindowsFolder } from '@/lib/worktree-selection';

/**
 * Shared session filter + group-by logic for the sidebars.
 *
 * The web dashboard sidebar (dashboard-layout.tsx) and the desktop sidebar
 * (desktop-sidebar.tsx) both drive their lists from `groupSessions` and share
 * localStorage keys, so a session lands in the same group in either one. Their
 * *controls* have diverged, though: only desktop exposes the Agent, Project and
 * Display rows, and the two disagree on status-filter labels. Every dimension
 * past `groupBy` is therefore an optional argument that defaults to "off", so
 * the web sidebar's three-argument call keeps its current behavior.
 */

export type StatusFilter =
  | 'all'
  | 'not_closed'
  | 'in_progress'
  | 'in_review'
  | 'done'
  | 'closed';

export type GroupBy = 'project' | 'status' | 'time';

/** localStorage keys shared by both sidebars. */
export const STATUS_FILTER_STORAGE_KEY = 'sidebar-status-filter';
export const GROUP_BY_STORAGE_KEY = 'sidebar-group-by';
export const AGENT_FILTER_STORAGE_KEY = 'sidebar-agent-filter';
export const PROJECT_ORDER_STORAGE_KEY = 'sidebar-project-order';
/** Desktop-only (see the divergence note above): sub-group projects by worktree. */
export const DISPLAY_WORKTREE_STORAGE_KEY = 'sidebar-display-worktree';
/** Display → Machines: one section per machine at the top level. */
export const DISPLAY_MACHINES_STORAGE_KEY = 'sidebar-display-machines';
/** The Machines view's collapsed sections, by machine id (`''` for none). */
export const MACHINE_SECTIONS_COLLAPSED_STORAGE_KEY = 'sidebar-machine-collapsed';

/** Group-key for sessions with no project at all. */
export const NO_PROJECT_KEY = '__no_project__';

/**
 * Stable identity of the project a session belongs to, for top-level grouping.
 *
 * Prefers the formal `project_id` (server-matched from the session's machine +
 * working dir, and — for a worktree — its repo root/remote), so two checkouts
 * of one repo collapse into a single group even when their folder names differ,
 * and two unrelated repos that happen to share a basename stay apart. Falls back
 * to the path basename when no project is linked (unchanged legacy behavior, and
 * a UUID never collides with a basename), and to `NO_PROJECT_KEY` for sessions
 * with no project path. Keep in sync with `projectDisplayName`.
 */
export function projectGroupKey(instance: AgentInstanceResponse): string {
  if (instance.project_id) return instance.project_id;
  return instance.project ? getLastPathPart(instance.project) : NO_PROJECT_KEY;
}

/**
 * Human label for a project group. Prefers the DB project's `name` when the
 * group is a linked project (identity-unification §5a) so the sidebar and Tasks
 * board show the same identity; falls back to the path basename for sessions
 * with no linked project. Never the raw id.
 */
function projectDisplayName(
  instances: AgentInstanceResponse[],
  projectsById?: Map<string, ProjectResponse>,
): string {
  const key = projectGroupKey(instances[0]);
  const dbName = projectsById?.get(key)?.name;
  if (dbName) return dbName;
  const first = instances.find((i) => i.project);
  return first?.project ? getLastPathPart(first.project) : key;
}

/**
 * Fold a reordering of the project groups on screen back into the full
 * project order.
 *
 * `full` ranks every project the user has — including ones with no session in
 * the current list (filtered out, archived-only, or simply idle) — and is what
 * gets synced to the backend; `rendered` is the on-screen subset in its new
 * order. The rendered keys are dealt back into the slots rendered keys held
 * before, so an off-screen project keeps its place instead of being dropped
 * from the order (and silently reset to recency) every time the user drags
 * with a status filter on. Keys not in `full` yet (a group whose project has
 * not loaded, or a basename group with no project) are appended first, so a
 * drag onto them still lands where it was dropped.
 */
export function mergeRenderedOrder(full: string[], rendered: string[]): string[] {
  const known = new Set(full);
  const base = [...full, ...rendered.filter((key) => !known.has(key))];
  const onScreen = new Set(rendered);
  const queue = [...rendered];
  return base.map((key) => (onScreen.has(key) ? queue.shift()! : key));
}

/**
 * The on-screen project keys with `dragging` moved to just before `overKey`,
 * or just after it when the pointer is over its lower half (`after`). Null
 * when nothing moves. Going by halves, not "take the hovered group's slot",
 * is what keeps a drag still: after moving past a taller group the pointer is
 * still over it, and the slot rule swapped the two back on the next dragover,
 * and again, for as long as the pointer stayed there. On halves that same
 * pointer asks for the order it already has.
 */
export function moveRenderedKey(
  rendered: string[],
  dragging: string,
  overKey: string,
  after: boolean,
): string[] | null {
  if (dragging === overKey) return null;
  const next = rendered.filter((key) => key !== dragging);
  const overIndex = next.indexOf(overKey);
  if (overIndex === -1) return null;
  next.splice(after ? overIndex + 1 : overIndex, 0, dragging);
  return next.every((key, i) => key === rendered[i]) ? null : next;
}

/**
 * A project list in the order the server answers with after
 * `PUT /projects/order`: the ranked ids first, then everything else in its
 * current order. Lets a drop reorder the cached list without a refetch.
 */
export function rankProjects<T extends { id: string }>(list: T[], ranked: string[]): T[] {
  const rank = new Map(ranked.map((id, i) => [id, i]));
  const head = list
    .filter((p) => rank.has(p.id))
    .sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
  return [...head, ...list.filter((p) => !rank.has(p.id))];
}

/** Distinct project groups present in the list, as `{ key, label }` pairs. */
export function distinctProjects(
  instances: AgentInstanceResponse[],
): { key: string; label: string }[] {
  const byKey = new Map<string, string>();
  for (const instance of instances) {
    const key = projectGroupKey(instance);
    if (key === NO_PROJECT_KEY) continue;
    if (!byKey.has(key)) {
      byKey.set(key, instance.project ? getLastPathPart(instance.project) : key);
    }
  }
  return Array.from(byKey, ([key, label]) => ({ key, label })).sort((a, b) =>
    a.label.localeCompare(b.label),
  );
}

/** Distinct agent type names present in the list (for the Agent filter menu). */
export function distinctAgentNames(instances: AgentInstanceResponse[]): string[] {
  const names = new Set<string>();
  for (const instance of instances) {
    if (instance.agent_type_name) names.add(instance.agent_type_name);
  }
  return Array.from(names).sort((a, b) => a.localeCompare(b));
}

/** Statuses that count as "closed" (terminal). */
export const CLOSED_STATUSES = new Set([
  'COMPLETED',
  'FAILED',
  'KILLED',
  'DELETED',
  'DISCONNECTED',
]);

/** Filter option set (value + human label), shared by both dropdowns.
    "Active" (formerly "Not closed") leads and is the default; "Archived"
    keeps the legacy 'closed' storage value. */
export const STATUS_FILTER_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: 'not_closed', label: 'Active' },
  { value: 'all', label: 'All' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'in_review', label: 'In Review' },
  { value: 'done', label: 'Done' },
  { value: 'closed', label: 'Archived' },
];

export const DEFAULT_STATUS_FILTER: StatusFilter = 'not_closed';

/**
 * Whether a given filter should restrict the backing fetch to active sessions
 * (mirrors the web sidebar's `setActiveOnly` call). Non-terminal filters only
 * need active sessions loaded.
 */
export const filterWantsActiveOnly = (filter: StatusFilter): boolean =>
  filter !== 'all' && filter !== 'done' && filter !== 'closed';

/** Last path segment of a project path (its display name). */
export function getLastPathPart(path: string): string {
  const cleanPath = path.replace(/\/+$/, '');
  const parts = cleanPath.split('/');
  return parts[parts.length - 1] || path;
}

export interface SessionGroup {
  key: string;
  label: string | null;
  instances: AgentInstanceResponse[];
}

/** One worktree of a project, with the sessions running in it (possibly none). */
export interface WorktreeSessionGroup {
  /** The worktree's folder, its identity: the listed worktree holding its
   *  sessions' `project` (in the spelling they registered), else that `project`
   *  itself; for a worktree with no sessions, git's `display_path`, else its
   *  path. */
  path: string;
  /** Display label: the live branch when git reported one, else the branch
   *  the sessions were started on. Empty for a detached HEAD. */
  branch: string;
  /** The branch a detached worktree is in the middle of rebasing, which is
   *  still the branch it is on to the user. Only from a live git list. */
  rebasingBranch?: string;
  /** Daemon-managed (under ~/vicoa/workspaces) → removable from the sidebar. */
  managed: boolean;
  /** Git no longer has a checkout at this folder (removed outside the app, or
   *  only a prunable registration is left). Always false without a git list. */
  missing: boolean;
  /** The remote branch `branch` pushes to, and the checkout's head commit:
   *  how its PR is found when that went up under another name (see
   *  `prForCheckout`). Only for a folder git reports as present. */
  upstream?: string;
  head?: string;
  instances: AgentInstanceResponse[];
}

export interface ProjectWorktreeSplit {
  /** Sessions started in the repo's main checkout (no `worktree_name`). */
  mainInstances: AgentInstanceResponse[];
  worktrees: WorktreeSessionGroup[];
}

/** One entry of the daemon's `git-worktree-list`, as the split consumes it:
 *  one linked worktree (the main checkout is reported apart and is never in the
 *  list). `display_path` (home-collapsed like a session's `project`), `prunable` and
 *  `upstream` are absent from an older daemon; all degrade to "unknown". */
export interface LiveWorktree {
  path: string;
  display_path?: string;
  branch: string;
  upstream?: string;
  head?: string;
  rebasing_branch?: string;
  managed: boolean;
  prunable?: boolean;
}

/** Folder-path identity: trailing separators never make two paths differ (a
 *  Windows folder's `\` among them), and a root keeps its own. */
export function normalizeWorktreePath(path: string): string {
  if (!isWindowsFolder(path)) return path.replace(/\/+$/, '') || path;
  const trimmed = path.replace(/[\\/]+$/, '');
  return /^[A-Za-z]:$/.test(trimmed) ? path.slice(0, 3) : trimmed || path;
}

/**
 * The distinct worktree folders a project's sessions run in (sorted, in the
 * same normalized form `splitProjectByWorktree` keys on). The sidebar fetches
 * a fresh `git worktree list` whenever this set changes, and records it as the
 * set the fetch can vouch for — see the `judgeable` argument below.
 */
export function worktreeSessionPaths(instances: AgentInstanceResponse[]): string[] {
  const paths = new Set<string>();
  for (const inst of instances) {
    if (inst.worktree_name) paths.add(normalizeWorktreePath(inst.project ?? ''));
  }
  return Array.from(paths).sort();
}

/** The repo's main checkout a session was registered in (`repo_root`, stamped
 *  on every git session, worktree or not), folder-normalized; null when absent
 *  (a non-git folder, or a session from before the stamp). */
function sessionRepoRoot(inst: AgentInstanceResponse): string | null {
  const root = inst.instance_metadata?.repo_root;
  return typeof root === 'string' && root.length > 0 ? normalizeWorktreePath(root) : null;
}

/** Where the sidebar lists one project's worktrees from, and which of its
 *  sessions' worktree folders that listing can speak for. */
export interface WorktreeListingTarget {
  /** The main checkout of the repo the worktree sessions belong to, from their
   *  stamped `repo_root`; null when none carries one. Where every worktree RPC
   *  (list, remove, start a session in one) must run. */
  repoRoot: string | null;
  /** A cwd of the repo that still exists, to run `git worktree list` from. */
  listPath: string;
  /** The repo's main checkout, for what it has checked out; null when unknown. */
  mainPath: string | null;
  /** Worktree folders (see `worktreeSessionPaths`) of the listed repo only. */
  worktreePaths: string[];
}

/**
 * Pick the repo to list a project's worktrees from. A project can hold
 * sessions of more than one repo (an umbrella repo that nests the product repo
 * as its own checkout, say), and `git worktree list` answers for one of them:
 * listed from the wrong one it holds none of the others' worktrees, which the
 * sidebar would read as every one of them being deleted.
 *
 * So the repo is the one the newest worktree session was registered in
 * (`repo_root`), not the folder of whichever main-checkout session happens to
 * be newest, and only worktree folders of that repo are offered to the list to
 * judge: a worktree of another repo is neither listed nor called missing, it
 * keeps rendering from its sessions. Without a stamped `repo_root` (sessions
 * from before it) there is nothing to tell the repos apart by, so this falls
 * back to the newest main-checkout session's folder and judges every worktree.
 *
 * `instances` is expected newest-first, as `groupSessions` returns it.
 */
export function worktreeListingTarget(instances: AgentInstanceResponse[]): WorktreeListingTarget {
  const repoRoot =
    instances.filter((i) => i.worktree_name).map(sessionRepoRoot).find((r) => r !== null) ?? null;
  if (repoRoot === null) {
    const mainPath = instances.find((i) => !i.worktree_name)?.project ?? null;
    return {
      repoRoot: null,
      listPath: mainPath ?? instances[0]?.project ?? '',
      mainPath,
      worktreePaths: worktreeSessionPaths(instances),
    };
  }
  return {
    repoRoot,
    listPath: repoRoot,
    mainPath: repoRoot,
    worktreePaths: worktreeSessionPaths(
      instances.filter((i) => {
        const root = sessionRepoRoot(i);
        return root === null || root === repoRoot;
      }),
    ),
  };
}

/** One project's sessions on one machine (see `splitProjectByMachine`). */
export interface MachineSessionGroup {
  /** Null for sessions that carry no machine (registered before sessions
   *  recorded one, or whose machine was forgotten), and for a project with no
   *  session on any known machine. */
  machineId: string | null;
  instances: AgentInstanceResponse[];
}

/**
 * Split one project's sessions by the machine they ran on. A main checkout, a
 * worktree and the branch it is on are all facts of one machine's disk: the
 * same `~/code/app` on two machines is two checkouts, and a `git worktree
 * list` from one of them says nothing about the other's folders.
 *
 * Sessions on at most one known machine stay a single group, machine-less ones
 * included (they most likely ran there), so a project that never left one
 * machine renders exactly as it did before machines were considered. With two
 * or more, one group per machine: `firstMachineId` (this computer) first, then
 * by each machine's newest session, with the machine-less sessions trailing in
 * a group of their own.
 *
 * `instances` is expected newest-first, as `groupSessions` returns it; each
 * group keeps that order.
 */
export function splitProjectByMachine(
  instances: AgentInstanceResponse[],
  firstMachineId: string | null = null,
): MachineSessionGroup[] {
  const byMachine = new Map<string, AgentInstanceResponse[]>();
  const unplaced: AgentInstanceResponse[] = [];
  for (const inst of instances) {
    const id = inst.machine_id;
    if (!id) {
      unplaced.push(inst);
      continue;
    }
    const list = byMachine.get(id);
    if (list) list.push(inst);
    else byMachine.set(id, [inst]);
  }
  if (byMachine.size <= 1) {
    const [only] = byMachine.keys();
    return [{ machineId: only ?? null, instances }];
  }
  // A Map iterates in insertion order, which over a newest-first list is the
  // order of each machine's newest session.
  const groups: MachineSessionGroup[] = Array.from(byMachine, ([machineId, list]) => ({
    machineId,
    instances: list,
  }));
  const first = firstMachineId ? groups.findIndex((g) => g.machineId === firstMachineId) : -1;
  if (first > 0) groups.unshift(...groups.splice(first, 1));
  if (unplaced.length > 0) groups.push({ machineId: null, instances: unplaced });
  return groups;
}

/** Whether a project's sessions ran on two or more machines (see
 *  `splitProjectByMachine`): the case where its rows say which machine. */
export function spansMachines(instances: readonly AgentInstanceResponse[]): boolean {
  let seen: string | null = null;
  for (const inst of instances) {
    if (!inst.machine_id) continue;
    if (seen === null) seen = inst.machine_id;
    else if (inst.machine_id !== seen) return true;
  }
  return false;
}

/** One machine's sessions in the Machines view (see `sessionsByMachine`). */
export interface MachineSection {
  /** Null: sessions that carry no machine. */
  machineId: string | null;
  instances: AgentInstanceResponse[];
}

/**
 * The order of the Machines view's sections, as machine ids: the machine list
 * as the backend answers it (the owner's dragged order first, then the
 * machines never ranked). While nothing is ranked, this computer
 * (`firstMachineId`) goes first; once the owner has an order, that order is
 * the same on every device, this one included. Neither a session's activity
 * nor a machine going on- or offline moves a section.
 */
export function machineSectionOrder(
  machines: readonly Pick<MachineSummary, 'machine_id' | 'position'>[] | undefined,
  firstMachineId: string | null,
): string[] {
  const ids = (machines ?? []).map((m) => m.machine_id);
  if ((machines ?? []).some((m) => m.position != null)) return ids;
  const first = firstMachineId ? ids.indexOf(firstMachineId) : -1;
  if (first > 0) ids.unshift(...ids.splice(first, 1));
  return ids;
}

/**
 * A machine list in the order the server answers with after
 * `PUT /machines/order`: the ranked ids first, numbered from 0, then
 * everything else unranked in its current order. Lets a drop reorder the
 * cached list without a refetch.
 */
export function rankMachines<T extends Pick<MachineSummary, 'machine_id' | 'position'>>(
  list: readonly T[],
  ranked: readonly string[],
): T[] {
  const rank = new Map(ranked.map((id, i) => [id, i]));
  const head = list
    .filter((m) => rank.has(m.machine_id))
    .sort((a, b) => (rank.get(a.machine_id) ?? 0) - (rank.get(b.machine_id) ?? 0))
    .map((m) => ({ ...m, position: rank.get(m.machine_id) ?? null }));
  const tail = list.filter((m) => !rank.has(m.machine_id)).map((m) => ({ ...m, position: null }));
  return [...head, ...tail];
}

/**
 * The Machines view's sections: sessions by the machine they ran on, plus a
 * section for each machine that has a folder of one of `projects`, in `order`
 * (see `machineSectionOrder`). A machine missing from `order` (the list not
 * loaded yet) follows the known ones, by id so it holds still too; sessions
 * with no machine come last. Each section keeps the input's order.
 */
export function sessionsByMachine(
  instances: readonly AgentInstanceResponse[],
  order: readonly string[],
  projects: readonly ProjectResponse[] = [],
): MachineSection[] {
  const byMachine = new Map<string | null, AgentInstanceResponse[]>();
  for (const inst of instances) {
    const id = inst.machine_id ?? null;
    const list = byMachine.get(id);
    if (list) list.push(inst);
    else byMachine.set(id, [inst]);
  }
  for (const { machine_id: id } of projects.flatMap((p) => p.directories)) {
    if (!byMachine.has(id)) byMachine.set(id, []);
  }
  const rank = new Map(order.map((id, i) => [id, i]));
  const place = (id: string | null): number =>
    id === null ? order.length + 1 : (rank.get(id) ?? order.length);
  return Array.from(byMachine, ([machineId, list]) => ({ machineId, instances: list })).sort(
    (a, b) =>
      place(a.machineId) - place(b.machineId) ||
      (a.machineId ?? '').localeCompare(b.machineId ?? ''),
  );
}

/** Key of one project's git view on one machine: a project spread over two
 *  machines has two repos to list, one per machine. */
export function gitViewKey(projectKey: string, machineId: string | null): string {
  return `${projectKey}::${machineId ?? ''}`;
}

/** Claude Code's own scratch worktrees (`EnterWorktree`) — agent-internal, so
 *  one with no Vicoa session in it is noise in a sidebar, not a workspace. */
export function isAgentScratchWorktree(path: string): boolean {
  return comparableFolderPath(path).includes('/.claude/worktrees/');
}

/**
 * The key of `live` for the deepest worktree holding `folder` at a path
 * boundary. Never across a scratch worktree's folder: that is its own checkout,
 * so a session in a gone one stays missing.
 */
function containingWorktreeFolder(folder: string, live: ReadonlyMap<string, LiveWorktree>): string | null {
  const target = comparableFolderPath(folder);
  let best: string | null = null;
  for (const [candidate, worktree] of live) {
    if (best !== null && candidate.length < best.length) continue;
    const isDisplayPath = candidate === normalizeWorktreePath(worktree.display_path ?? '');
    if (best !== null && candidate.length === best.length && !isDisplayPath) continue;
    const within = comparableFolderPath(candidate);
    if (target !== within && !target.startsWith(`${within}/`)) continue;
    if (isAgentScratchWorktree(target.slice(within.length))) continue;
    best = candidate;
  }
  return best;
}

/** Order worktrees by their most-recent session (empty ones last, then by name). */
function sortWorktrees(worktrees: WorktreeSessionGroup[]): WorktreeSessionGroup[] {
  const recency = (g: WorktreeSessionGroup): number => {
    const first = g.instances[0];
    return first ? new Date(first.latest_message_at || first.started_at).getTime() : -Infinity;
  };
  return [...worktrees].sort((a, b) => {
    const ra = recency(a);
    const rb = recency(b);
    if (ra !== rb) return rb - ra;
    return a.branch.localeCompare(b.branch);
  });
}

/**
 * Split one project's sessions into its main checkout plus a group per worktree.
 *
 * A worktree's identity is its FOLDER (see `WorktreeSessionGroup.path`), never
 * its branch; a session in a subfolder of a listed worktree joins that worktree.
 * Switching branches inside a worktree therefore keeps every session in the
 * same group and only changes the label; the old branch-keyed split turned
 * one folder into two groups as soon as a session was started after a
 * `git checkout -b`. Sessions with no `worktree_name` are the main checkout.
 * A session always keeps its own node: a removed worktree never folds its
 * sessions into main, it is shown as `missing` instead.
 *
 * `gitWorktrees` (the live `git worktree list`) supplies the current branch for
 * the label, the managed flag, the `missing` verdict, the worktree a subfolder
 * session belongs to, and worktrees with no session (#4). Pass `null` on web /
 * before it resolves: grouping then runs off the sessions' stored fields
 * (label = `worktree_name`, the branch at session start).
 *
 * `judgeable` is the set of session folders that existed when `gitWorktrees`
 * was fetched. Only a group holding one of them can be called `missing`: a
 * session that appeared after the fetch (a just-started "new worktree" session)
 * is not in it, and a list older than the session has no standing to say its
 * folder is gone — it was simply fetched before the folder was created. Omit it to judge every
 * folder (the list is known to be current).
 *
 * `instances` is expected newest-first (as `groupSessions` returns), so each
 * worktree's most recent session leads and drives the group ordering.
 */
export function splitProjectByWorktree(
  instances: AgentInstanceResponse[],
  gitWorktrees: ReadonlyArray<LiveWorktree> | null,
  judgeable?: ReadonlySet<string>,
): ProjectWorktreeSplit {
  const live = new Map<string, LiveWorktree>();
  for (const w of gitWorktrees ?? []) {
    live.set(normalizeWorktreePath(w.path), w);
    if (w.display_path) live.set(normalizeWorktreePath(w.display_path), w);
  }

  const mainInstances: AgentInstanceResponse[] = [];
  const byPath = new Map<string, AgentInstanceResponse[]>();
  for (const inst of instances) {
    if (inst.worktree_name) {
      const folder = normalizeWorktreePath(inst.project ?? '');
      const key = containingWorktreeFolder(folder, live) ?? folder;
      const arr = byPath.get(key);
      if (arr) arr.push(inst);
      else byPath.set(key, [inst]);
    } else {
      mainInstances.push(inst); // main checkout
    }
  }
  const claimed = new Set<LiveWorktree>();

  const worktrees: WorktreeSessionGroup[] = [];
  for (const [path, group] of byPath) {
    const liveInfo = live.get(path);
    if (liveInfo) claimed.add(liveInfo);
    const present = liveInfo !== undefined && !liveInfo.prunable;
    worktrees.push({
      path,
      // Live branch wins (it may have changed since the session started); the
      // stored name is the label when git is unavailable or the folder is gone.
      branch: present ? liveInfo.branch : group[0]?.worktree_name ?? '',
      ...(present
        ? {
            upstream: liveInfo.upstream,
            head: liveInfo.head,
            rebasingBranch: liveInfo.rebasing_branch,
          }
        : {}),
      managed: liveInfo ? liveInfo.managed : isManagedWorktreePath(path),
      missing:
        gitWorktrees !== null &&
        !present &&
        (judgeable === undefined ||
          group.some((i) => judgeable.has(normalizeWorktreePath(i.project ?? '')))),
      instances: group,
    });
  }
  if (gitWorktrees) {
    for (const w of gitWorktrees) {
      if (claimed.has(w) || w.prunable || isAgentScratchWorktree(w.path)) continue;
      worktrees.push({
        path: normalizeWorktreePath(w.display_path ?? w.path),
        branch: w.branch,
        upstream: w.upstream,
        head: w.head,
        rebasingBranch: w.rebasing_branch,
        managed: w.managed,
        missing: false,
        instances: [],
      });
    }
  }
  return { mainInstances, worktrees: sortWorktrees(worktrees) };
}

/**
 * Order of project groups: `projectOrder` first (by index), then keys it
 * doesn't know sorted by key, the no-project group always last.
 */
export function compareProjectKeys(projectOrder: string[]): (a: string, b: string) => number {
  return (a, b) => {
    if (a === NO_PROJECT_KEY) return 1;
    if (b === NO_PROJECT_KEY) return -1;
    const rankA = projectOrder.indexOf(a);
    const rankB = projectOrder.indexOf(b);
    if (rankA !== -1 && rankB !== -1) return rankA - rankB;
    if (rankA !== -1) return -1;
    if (rankB !== -1) return 1;
    return a.localeCompare(b);
  };
}

/**
 * The project groups plus an empty one for each project of the user's that has
 * no session in the loaded list, so a project stays in the sidebar between
 * sessions (its row starts a session rather than collapsing). Only projects a
 * session can be started in from here: the user's own, or their team's with
 * editor standing, not archived, with a folder on one of their machines (the
 * new-session page starts from it). `loaded` is the unfiltered list, so a
 * project whose sessions are only filtered out or pinned is not empty and stays
 * hidden as before. New groups take their place by `projectOrder`; "Pinned"
 * stays first.
 *
 * `activeOnly` says the list was fetched without closed sessions. A session the
 * fetch would not return (deleted, or closed under an active-only fetch) is
 * still in `loaded` only because a live update changed it since, so it doesn't
 * count: archiving or deleting a project's last session would otherwise hide
 * the project until the next refetch drops the row and brings it back empty.
 *
 * With `machineId` (a section of the Machines view), only that machine's
 * folders and sessions count; null is the section with no machine, which gets
 * no empty group.
 */
export function withEmptyProjectGroups(
  groups: SessionGroup[],
  projects: readonly ProjectResponse[],
  loaded: readonly AgentInstanceResponse[],
  projectOrder: string[],
  activeOnly: boolean = false,
  machineId?: string | null,
): SessionGroup[] {
  const present = new Set(groups.map((group) => group.key));
  for (const instance of loaded) {
    if (machineId !== undefined && (instance.machine_id ?? null) !== machineId) continue;
    if (instance.status === 'DELETED' || (activeOnly && CLOSED_STATUSES.has(instance.status))) continue;
    present.add(projectGroupKey(instance));
  }
  const added: SessionGroup[] = projects
    .filter(
      (p) =>
        !present.has(p.id) &&
        !p.is_archived &&
        p.directories.some((d) => machineId === undefined || d.machine_id === machineId) &&
        (!p.owner || (isOwnTeamProject(p) && projectRoleAtLeast(p.role, 'editor'))),
    )
    .map((p) => ({ key: p.id, label: p.name, instances: [] }));
  if (added.length === 0) return groups;
  const pinned = groups.filter((group) => group.key === 'PINNED');
  const compareKeys = compareProjectKeys(projectOrder);
  const rest = [...groups.filter((group) => group.key !== 'PINNED'), ...added].sort((a, b) =>
    compareKeys(a.key, b.key),
  );
  return [...pinned, ...rest];
}

/**
 * Whether a session passes the sidebar's Status and Agent filters. The one
 * rule for every session row: the user's own, other people's under a
 * project's Team row, and "Shared with me".
 */
export function matchesSessionFilters(
  instance: AgentInstanceResponse,
  statusFilter: StatusFilter,
  agentFilter: string = 'all',
): boolean {
  if (agentFilter !== 'all' && instance.agent_type_name !== agentFilter) return false;
  switch (statusFilter) {
    case 'all':         return true;
    case 'not_closed':  return !CLOSED_STATUSES.has(instance.status);
    case 'in_progress': return instance.status === 'ACTIVE' || instance.status === 'STALE';
    case 'in_review':   return instance.status === 'AWAITING_INPUT';
    case 'done':        return instance.status === 'REVIEWED';
    case 'closed':      return CLOSED_STATUSES.has(instance.status);
    default:            return true;
  }
}

/**
 * Sort (newest first, pinned pulled to the top), filter by status and agent,
 * then group by the chosen dimension. Pinned sessions always form the first
 * "Pinned" group, are excluded from the other groups, and (like the status
 * filter) are exempt from the agent filter.
 */
export function groupSessions(
  instances: AgentInstanceResponse[],
  statusFilter: StatusFilter,
  groupBy: GroupBy,
  agentFilter: string = 'all',
  projectOrder: string[] = [],
  projectsById?: Map<string, ProjectResponse>,
): SessionGroup[] {
  const sortedInstances = [...instances].sort((a, b) => {
    const aTime = new Date(a.latest_message_at || a.started_at).getTime();
    const bTime = new Date(b.latest_message_at || b.started_at).getTime();
    return bTime - aTime;
  });

  const pinnedInstances = sortedInstances.filter((i) => i.pinned_at);
  const pinnedIds = new Set(pinnedInstances.map((i) => i.id));
  const unpinnedSorted = sortedInstances.filter((i) => !pinnedIds.has(i.id));

  const agentVisible = unpinnedSorted.filter((i) =>
    matchesSessionFilters(i, statusFilter, agentFilter),
  );

  // Archived projects drop out of the sidebar (cross-device declutter, §5b —
  // replaces the old per-device localStorage hide). Sessions with no project, or
  // whose project isn't loaded yet, always show.
  const visibleInstances =
    !projectsById || projectsById.size === 0
      ? agentVisible
      : agentVisible.filter((i) => {
          const project = i.project_id ? projectsById.get(i.project_id) : undefined;
          return !project?.is_archived;
        });

  let groups: SessionGroup[];
  if (groupBy === 'project') {
    const projectMap = new Map<string, AgentInstanceResponse[]>();
    for (const instance of visibleInstances) {
      const key = projectGroupKey(instance);
      if (!projectMap.has(key)) projectMap.set(key, []);
      projectMap.get(key)!.push(instance);
    }
    // `projectOrder` first (indices in it) — the sidebar feeds it the backend's
    // project list, which is the user's synced drag order and then recency, so
    // a never-dragged project still lands by recency rather than by the
    // arbitrary id order below — then keys it doesn't know (a basename group
    // with no project, or before the list loads) sorted by key, no-project
    // always last. `key` is the project_id (or basename fallback); the display
    // label is derived separately so a linked project never shows its raw id.
    const compareKeys = compareProjectKeys(projectOrder);
    groups = Array.from(projectMap.entries())
      .sort(([a], [b]) => compareKeys(a, b))
      .map(([key, groupInstances]) => ({
        key,
        label:
          key !== NO_PROJECT_KEY
            ? projectDisplayName(groupInstances, projectsById)
            : null,
        instances: groupInstances,
      }));
  } else if (groupBy === 'time') {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfYesterday = startOfToday - 86400000;
    const startOf7Days = startOfToday - 6 * 86400000;
    const startOf30Days = startOfToday - 29 * 86400000;
    const getInstanceTime = (i: AgentInstanceResponse) =>
      new Date(i.latest_message_at || i.started_at).getTime();
    groups = [
      { key: 'TODAY',     label: 'Today',        instances: visibleInstances.filter((i) => getInstanceTime(i) >= startOfToday) },
      { key: 'YESTERDAY', label: 'Yesterday',    instances: visibleInstances.filter((i) => getInstanceTime(i) >= startOfYesterday && getInstanceTime(i) < startOfToday) },
      { key: 'LAST7',     label: 'Last 7 days',  instances: visibleInstances.filter((i) => getInstanceTime(i) >= startOf7Days && getInstanceTime(i) < startOfYesterday) },
      { key: 'LAST30',    label: 'Last 30 days', instances: visibleInstances.filter((i) => getInstanceTime(i) >= startOf30Days && getInstanceTime(i) < startOf7Days) },
      { key: 'OLDER',     label: 'Older',        instances: visibleInstances.filter((i) => getInstanceTime(i) < startOf30Days) },
    ];
  } else {
    groups = [
      { key: 'IN_PROGRESS', label: 'In Progress', instances: visibleInstances.filter((i) => ['ACTIVE', 'STALE'].includes(i.status)) },
      { key: 'IN_REVIEW',   label: 'In Review',   instances: visibleInstances.filter((i) => i.status === 'AWAITING_INPUT') },
      { key: 'DONE',        label: 'Done',        instances: visibleInstances.filter((i) => i.status === 'REVIEWED') },
      ...(statusFilter === 'all' || statusFilter === 'closed'
        ? [{ key: 'CLOSED', label: 'Archived', instances: visibleInstances.filter((i) => CLOSED_STATUSES.has(i.status)) }]
        : []),
    ];
  }

  if (pinnedInstances.length > 0) {
    groups = [{ key: 'PINNED', label: 'Pinned', instances: pinnedInstances }, ...groups];
  }

  return groups;
}
