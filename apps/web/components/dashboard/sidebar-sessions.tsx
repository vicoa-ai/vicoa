'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  Loader2,
  ListFilter,
  Archive,
  ChevronRight,
  Download,
  Kanban,
  ListTodo,
  LogOut,
  MessageCircleMore,
  MoreHorizontal,
  PanelLeftClose,
  Plus,
  Settings,
  Share,
  Trash2,
} from 'lucide-react';
import { AutomationIcon } from '@/components/dashboard/automation-icon';
import { Collapse } from '@/components/ui/collapse';
import { FlipList } from '@/components/ui/flip-list';
import { buttonVariants } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { FilterOptionItem, FilterSubRow } from '@/components/dashboard/filter-menu';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { cn } from '@/lib/utils';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { useSessionOperations, useCopyToClipboard } from '@/lib/hooks/use-session-operations';
import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import { useCalmReorder } from '@/lib/hooks/use-calm-reorder';
import { useRevealClass } from '@/lib/hooks/use-reveal-class';
import { SessionRowAvatars } from '@/components/dashboard/session-participants';
import { agentPrincipal, useAgentProfiles } from '@/lib/use-agent-profiles';
import { agentChatPath, agentNewChatPath, agentSettingsPath } from '@/lib/agent-chat-paths';
import { deleteAgent } from '@/lib/agent-delete';
import { placeUnderAgent, splitAgentSessions, type AgentRow } from '@/lib/agent-sidebar';
import { SidebarAgents } from '@/components/dashboard/sidebar-agents';
import { DeleteAgentDialog } from '@/components/dashboard/delete-agent-dialog';
import { NewAgentDialog } from '@/components/dashboard/new-agent-dialog';
import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import {
  SessionActionsMenu,
  SessionActionContextMenuItems,
  buildSessionActions,
  type SessionActionsConfig,
} from '@/components/dashboard/session-actions-menu';
import {
  createProjectForFolder,
  fileableProjects,
  sessionProjectChoices,
} from '@/components/dashboard/session-project-choices';
import { loadPersistedSelection } from '@/lib/agent-catalog';
import { NewSessionButton, newSessionHref } from '@/components/dashboard/new-session-button';
import { WorktreeSubGroupHeader } from '@/components/dashboard/worktree-sub-group-header';
import { MachineBadge } from '@/components/dashboard/machine-badge';
import type {
  AgentInstanceResponse,
  AgentProfile,
  MachineSummary,
  ProjectResponse,
} from '@/lib/backend-api';
import { ProjectIcon } from '@/components/dashboard/task-ui';
import { projectSettingsHref as settingsHrefForProject } from '@/lib/project-settings-route';
import { canonicalPath, newProjectFolder, relativeSubpath } from '@/lib/project-paths';
import {
  awaitsUser,
  folderApart,
  groupStartedSessions,
  hasWorkToStop,
} from '@/lib/started-sessions';
import { useProjects } from '@/lib/use-projects';
import { sessionForNewChat } from '@/lib/workspace/new-chat-session';
import {
  arriveWithNewChat,
  leaveWorkspacesIn,
  requestNewChat,
  requestOpenSession,
} from '@/lib/workspace/session-signals';
import { forgetWorkspacesIn } from '@/lib/workspace/forget';
import { focusedChatId } from '@/lib/workspace/layout';
import { loadLayout } from '@/lib/workspace/persist';
import { rollupOf } from '@/lib/workspace/rollup';
import { workspaceOfRow, type MachineFolder } from '@/lib/workspace/workspace-key';
import {
  SIDEBAR_COLLAPSE_PREF,
  isRowCollapsed,
  parseCollapseOverrides,
  toggleRowCollapsed,
  type CollapseOverrides,
} from '@/lib/sidebar-collapse';
import { RollupMarks, WorkspaceRollupMark } from '@/components/dashboard/workspace-rollup-mark';
import { machineLabeler, useMachines } from '@/lib/use-machines';
import { toast } from '@/lib/toast';
import { MachineSectionHeader } from '@/components/dashboard/machine-section-header';
import { useLocalMachineId } from '@/lib/use-is-local-machine';
import { useTerminalSessions } from '@/components/terminal-pane/terminal-sessions';
import {
  formatSidebarTime,
  getSessionTitle,
} from '@/components/dashboard/session-display';
import {
  AGENT_FILTER_STORAGE_KEY,
  CLOSED_STATUSES,
  DEFAULT_STATUS_FILTER,
  DISPLAY_MACHINES_STORAGE_KEY,
  DISPLAY_WORKTREE_STORAGE_KEY,
  distinctAgentNames,
  filterWantsActiveOnly,
  gitViewKey,
  groupSessions,
  matchesSessionFilters,
  isAgentScratchWorktree,
  MACHINE_SECTIONS_COLLAPSED_STORAGE_KEY,
  machineSectionOrder,
  mergeRenderedOrder,
  moveRenderedKey,
  projectGroupKey,
  rankMachines,
  rankProjects,
  normalizeWorktreePath,
  sessionsByMachine,
  spansMachines,
  splitProjectByMachine,
  splitProjectByWorktree,
  withEmptyProjectGroups,
  worktreeListingTarget,
  GROUP_BY_STORAGE_KEY,
  PROJECT_ORDER_STORAGE_KEY,
  STATUS_FILTER_OPTIONS,
  STATUS_FILTER_STORAGE_KEY,
  type GroupBy,
  type SessionGroup,
  type StatusFilter,
} from '@/components/dashboard/session-grouping';
import {
  isMachineOnline,
  isReachable,
  liveStateHint,
  liveStateLabel,
  resolveLiveState,
} from '@/lib/session-liveness';
import {
  canResumeSession,
  isWithinResumeGrace,
  resumeBlockedMessage,
  resumeBlockedReason,
  resumeBlockedShortLabel,
  resumeSession,
} from '@/lib/session-resume';
import { useNow } from '@/lib/hooks/use-session-liveness';
import { isMacPlatform, matchesShortcut } from '@/lib/desktop-shortcuts';
import { getPref, setPref } from '@/lib/desktop-prefs';
import {
  RenameSessionDialog,
  DeleteSessionDialog,
  WorktreeDeleteDialog,
} from '@/components/dashboard/session-dialogs';
import { ShareLinkDialog, type ShareTarget } from '@/components/dashboard/share-link-dialog';
import { ImportProjectSessionsDialog } from '@/components/dashboard/import-sessions-dialog';
import { useArchiveSession } from '@/components/dashboard/archive-session';
import {
  LeaveProjectDialog,
  ProjectIconWithOwner,
  SidebarSharedWithMe,
} from '@/components/dashboard/sidebar-shared-with-me';
import { useSharedSessions, useWatchInstances } from '@/lib/hooks/use-shared-sessions';
import { isFollowedSharedProject, isOwnTeamProject } from '@/lib/shared-with-me';
import {
  TEAM_EXPANDED_STORAGE_KEY,
  teamRowLabel,
  teamSessionsByProject,
  withTeamOnlyGroups,
} from '@/components/dashboard/team-sessions';
import { TeamSubGroup } from '@/components/dashboard/team-sub-group';
import { sessionRowPeople } from '@/lib/session-people';
import { isDesktopLocal } from '@/lib/runtime-config';
import { canImportFrom } from '@/lib/session-import';
import { projectRoleAtLeast } from '@/lib/backend-api';
import {
  githubPrListRequestedAt,
  PR_CACHE_TTL_MS,
  rpcGitStatus,
  rpcGitWorktreeListWithMain,
  rpcGitWorktreeRemove,
  rpcGithubPrListCached,
  type PrSnapshot,
  type WorktreeInfo,
} from '@/components/files-git-panel/rpc';
import { prForCheckout, type PrInfo } from '@/components/dashboard/pr-status';
import {
  checkoutRefBranch,
  checkoutRefLabel,
  checkoutRefOf,
  checkoutRefOfStatus,
  type CheckoutRef,
} from '@/lib/checkout-ref';

/** More rows than this changing places at once is another view of the list, not
 *  something that happened to a session. */
const MAX_GLIDING_ROWS = 4;

// Selected-row highlight for session rows (filter-menu.tsx carries its own copy).
const ITEM_SELECTED = 'bg-foreground/[0.08] dark:bg-foreground/10 text-foreground';

/** The locally cached project order, or null when unset / malformed. */
function readSavedProjectOrder(): string[] | null {
  const saved = getPref<unknown>(PROJECT_ORDER_STORAGE_KEY);
  return Array.isArray(saved) && saved.every((k) => typeof k === 'string')
    ? (saved as string[])
    : null;
}

/** Cache the order locally (first-paint seed); skips a no-op rewrite, since
    on desktop every write lands in settings.json. */
function cacheProjectOrder(order: string[]): void {
  const saved = readSavedProjectOrder();
  if (saved && saved.length === order.length && saved.every((k, i) => k === order[i])) return;
  setPref(PROJECT_ORDER_STORAGE_KEY, order);
}

// Group-by options. Order + labels mirror the web sidebar.
const GROUP_BY_OPTIONS: { value: GroupBy; label: string }[] = [
  { value: 'project', label: 'Project' },
  { value: 'status', label: 'Status' },
  { value: 'time', label: 'Time' },
];

/** Per-project git view backing worktree display: the live worktree list plus
    what the main checkout has checked out (the "main folder" header), null
    while unknown. `worktrees`
    is null when the list could not be fetched (machine offline, old daemon,
    cwd gone) — "unknown", which must never read as "no worktrees": that is
    what would flag every session's worktree as deleted. */
interface ProjectGitView {
  mainRef: CheckoutRef | null;
  worktrees: WorktreeInfo[] | null;
  /** Session folders that existed when `worktrees` was fetched — the only ones
      the list can vouch for (see `splitProjectByWorktree`'s `judgeable`). */
  judgeable: ReadonlySet<string>;
  /** This repo's open/merged/closed PRs keyed by head branch, for the branch
      icons. Empty when the repo has no GitHub remote or `gh` is unavailable;
      a transient `gh` failure keeps the last answer rather than emptying it. */
  prs: Record<string, PrInfo>;
  /** When the request behind `prs` went out (0 = never): a slow answer that
      lands after a newer one must not overwrite it. */
  prsFetchedAt: number;
}

interface ImportTarget {
  project: ProjectResponse;
  machines: MachineSummary[];
}

interface NewSessionStart {
  workspaceFolders: readonly MachineFolder[];
  fallbackHref: string;
  followsLastWorktreePick?: boolean;
}

interface SessionRowOptions {
  /** Where it runs, when that isn't clear from where the row is. */
  machineLabel?: string | null;
  folderLabel?: string | null;
  underStarter?: boolean;
  /** Listed under its agent, whose face would say nothing on each row. */
  underAgent?: boolean;
  fold?: { started: readonly AgentInstanceResponse[]; folded: boolean; onToggle: () => void };
}

/** One rendered row-group under a project: the main folder or a worktree. */
interface RenderedSubGroup {
  key: string;
  label: string;
  /** What the checkout has checked out, when known: tags the label when it is
      not a plain branch (detached, or mid-rebase). */
  checkoutRef?: CheckoutRef;
  instances: AgentInstanceResponse[];
  newSession: NewSessionStart | null;
  /** Absolute path. Null when the checkout is on someone else's machine;
      `machineId` is null when its sessions carry none. */
  folder: { machineId: string | null; path: string } | null;
  /** Null unless the project's checkouts span machines. */
  machineLabel: string | null;
  worktreeBranch?: string;
  /** Git no longer has a checkout at this folder (see WorktreeSessionGroup). */
  missing: boolean;
  /** Null when it can't be removed: the main checkout, or a worktree on no
      known machine. */
  remove: WorktreeToRemove | null;
  /** This group's branch PR, when it has one — colors the branch icon. */
  pr: PrInfo | null;
}

interface WorktreeToRemove {
  machineId: string;
  /** The repo's main checkout; null when it isn't known. */
  repoDir: string | null;
  /** `~` allowed. */
  path: string;
  homeDir: string | null;
  checkoutRef: CheckoutRef;
}

function leaveWorktree({ machineId, repoDir, path, homeDir }: WorktreeToRemove): void {
  leaveWorkspacesIn(
    { machineId, path: canonicalPath(path, homeDir) },
    repoDir
      ? newSessionHref({ directory: repoDir, machineId, worktree: 'new' })
      : '/dashboard/sessions/new',
  );
}

function sessionsOfEntry(entry: {
  split: boolean;
  subs: readonly RenderedSubGroup[];
  group: SessionGroup;
}): AgentInstanceResponse[] {
  return entry.split ? entry.subs.flatMap((sub) => sub.instances) : entry.group.instances;
}

/** How often the git view of a repo with a live worktree is re-checked while
    the window is visible. The backstop for what nothing announces: a merge on
    github.com, CI finishing, a PR opened from a terminal or by an agent of
    another project, a branch switched in a terminal. */
const PR_POLL_INTERVAL_MS = 3 * 60_000;

/** Floor between two refreshes of one repo set off by its sessions ending
    turns; a burst of agents finishing collapses into one trailing refresh. */
const PR_TURN_REFRESH_MIN_INTERVAL_MS = 30_000;

/** A session in one of these is mid-turn; leaving them ends the turn. */
const WORKING_STATUSES: ReadonlySet<string> = new Set(['ACTIVE', 'STALE']);

/** Whether a project can draw any branch row, and so any PR icon: git lists a
    linked worktree the sidebar would show, a session sits in one, or the list
    is unknown. Anything else renders flat, where a `gh` call is wasted quota. */
function hasWorktreeRows(worktrees: WorktreeInfo[] | null, worktreePaths: string[]): boolean {
  return (
    worktrees === null ||
    worktreePaths.length > 0 ||
    worktrees.some((w) => !w.prunable && !isAgentScratchWorktree(w.path))
  );
}

/** Whether the poll should re-check this repo: it has a live worktree, whose
    row can gain a PR, change state or switch branch at any time. One whose PR
    merged counts too: a reused worktree opens a new one. An unknown worktree
    list is skipped: that is an unreachable machine, where the calls would only
    fail the same way; the next focus retries the whole view. */
function wantsPoll(view: ProjectGitView): boolean {
  return (view.worktrees ?? []).some((w) => !w.prunable && !isAgentScratchWorktree(w.path));
}

/** A checkout's identity across machines: its folder on its machine. */
function checkoutKey(machineId: string, path: string): string {
  return `${machineId}::${path}`;
}

/** A project's repo on one machine, whose git view the sidebar keeps (see
    `useProjectWorktrees`). `key` is `gitViewKey(project, machine)`. */
interface GitViewTarget {
  key: string;
  machineId: string | null;
  listPath: string;
  mainPath: string | null;
  worktreePaths: string[];
}

/** One project's git view as just fetched. `prs` is null on a transient
    failure. */
interface FetchedGitView {
  mainRef: CheckoutRef | null;
  worktrees: WorktreeInfo[] | null;
  judgeable: ReadonlySet<string>;
  prs: PrSnapshot | null;
}

/** Fetch one project's worktree list, main-checkout branch and PRs, reusing a
    PR request sent within `prMaxAgeMs`. Never rejects: each failure is folded
    into its field. */
async function fetchGitView(
  target: GitViewTarget,
  machineId: string,
  prMaxAgeMs: number,
): Promise<FetchedGitView> {
  // Captured before the RPCs go out: a folder that appears while they are in
  // flight is not something this list can speak for either.
  const judgeable = new Set(target.worktreePaths);
  const listing = await rpcGitWorktreeListWithMain(machineId, target.listPath).catch(() => null);
  const worktrees = listing?.worktrees ?? null;
  // The main checkout's branch comes with the list. `git status` (a full
  // working-tree scan, the slowest call of a refresh) only answers for a
  // daemon that predates `main_branch`, or a detached main checkout, which it
  // labels by commit (and, mid-rebase, by the branch being rebased). A failed
  // list means the machine can't answer either.
  const mainRef =
    !target.mainPath || !listing
      ? null
      : listing.mainBranch
        ? checkoutRefOf({ branch: listing.mainBranch })
        : await rpcGitStatus(machineId, target.mainPath)
            .then(checkoutRefOfStatus)
            .catch(() => null);
  // Cached, unlike the local-git calls above: this one spends a GitHub API
  // request, and `focus` fires as often as the user alt-tabs. Not asked at all
  // for a project with no branch rows to decorate.
  const prs: PrSnapshot | null = hasWorktreeRows(worktrees, target.worktreePaths)
    ? await rpcGithubPrListCached(machineId, target.listPath, prMaxAgeMs).catch(() => null)
    : { prs: {}, fetchedAt: Date.now() };
  return { mainRef, worktrees, judgeable, prs };
}

/** Fold a fetch into the view on hand. The git half always replaces it; the
    PRs only when this answer was requested later than the one shown, and never
    with a failure, so neither a transient `gh` error nor a slow response that
    lands after a newer one costs the icons. */
function mergeGitView(old: ProjectGitView | undefined, fresh: FetchedGitView): ProjectGitView {
  const { prs, ...git } = fresh;
  const kept = old && (prs === null || old.prsFetchedAt > prs.fetchedAt) ? old : null;
  return {
    ...git,
    prs: kept ? kept.prs : prs?.prs ?? {},
    prsFetchedAt: kept ? kept.prsFetchedAt : prs?.fetchedAt ?? 0,
  };
}

/**
 * Fetch, per project, its `git worktree list`, its main-checkout branch and
 * its PRs. Keyed by the caller's group key. `listPath` is a cwd that still
 * exists — the main checkout when known (git lists a repo's worktrees from any
 * of them, but not from a folder that is gone); `mainPath` is a main-checkout
 * session's cwd, needed because git-status on a worktree path would return
 * that worktree's branch, not the repo's.
 *
 * Refetched on window focus since worktrees can be created/removed and branches
 * switched outside the app, and whenever a session shows up in a folder the
 * last fetch didn't know (`worktreePaths` changes) — a "new worktree" session
 * arrives over the WebSocket right after the daemon created its folder, so
 * the list on hand predates the folder. Each view remembers the folders it was
 * fetched against; only those may be judged missing, which is what keeps that
 * new session from flashing `deleted` until the refetch lands. A failed list
 * resolves to `null` ("unknown") rather than an error — the sidebar falls back
 * to its session-derived baseline and makes no claim about which worktrees
 * still exist.
 *
 * A single project also refreshes on its own: through `requestProjectRefresh`
 * when one of its sessions ends a turn (the agent may just have switched a
 * branch, or opened or merged a PR, while the user watched, so no focus event
 * comes), and on a slow poll while the window is visible. Both re-read the
 * branches with the PRs: a PR is matched to a row by its branch, so a fresh PR
 * list against a stale branch name still shows the wrong one.
 */
function useProjectWorktrees(
  targets: ReadonlyArray<GitViewTarget>,
  refreshNonce: number,
): {
  views: Map<string, ProjectGitView>;
  /** A session of this project ended a turn: re-fetch its git view. */
  requestProjectRefresh: (key: string) => void;
} {
  const [views, setViews] = useState<Map<string, ProjectGitView>>(new Map());
  // The latest targets and views, for the timer-driven refreshes below, which
  // must not re-arm on every render.
  const targetsRef = useRef(targets);
  const viewsRef = useRef(views);
  useEffect(() => {
    targetsRef.current = targets;
    viewsRef.current = views;
  });
  // Primitive dep: only re-run when the target set changes, not every render.
  const signature = JSON.stringify(
    targets.map((t) => [
      t.key,
      t.machineId ?? '',
      t.listPath,
      t.mainPath ?? '',
      t.worktreePaths,
    ]),
  );

  useEffect(() => {
    let cancelled = false;
    const fetchAll = async () => {
      const entries = await Promise.all(
        targets.map(async (t) =>
          t.machineId && t.listPath
            ? ([t.key, await fetchGitView(t, t.machineId, PR_CACHE_TTL_MS)] as const)
            : null,
        ),
      );
      if (cancelled) return;
      setViews((prev) => {
        const next = new Map<string, ProjectGitView>();
        for (const entry of entries) {
          if (entry) next.set(entry[0], mergeGitView(prev.get(entry[0]), entry[1]));
        }
        return next;
      });
    };
    void fetchAll();
    const onFocus = () => void fetchAll();
    window.addEventListener('focus', onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
    };
    // `signature` captures the meaningful contents of `targets`; `refreshNonce`
    // forces a refetch after a removal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, refreshNonce]);

  /** Re-fetch one project's git view, reusing a PR request sent within
      `maxAgeMs`. */
  const refreshProject = useCallback((key: string, maxAgeMs: number) => {
    const target = targetsRef.current.find((t) => t.key === key);
    const view = viewsRef.current.get(key);
    // No view yet: the full fetch still in flight covers it. A project with no
    // branch rows shows nothing a refresh could change.
    if (!target?.machineId || !target.listPath || !view) return;
    if (!hasWorktreeRows(view.worktrees, target.worktreePaths)) return;
    void fetchGitView(target, target.machineId, maxAgeMs).then((fresh) =>
      setViews((prev) =>
        // Gone from the sidebar meanwhile: don't bring it back.
        prev.has(key) ? new Map(prev).set(key, mergeGitView(prev.get(key), fresh)) : prev,
      ),
    );
  }, []);

  // Per project: the trailing turn-end refresh queued for it, and when the
  // latest turn it covers ended.
  const turnRefreshes = useRef(new Map<string, { timer: number; since: number }>());
  const requestProjectRefresh = useCallback(
    (key: string) => {
      const now = Date.now();
      const queued = turnRefreshes.current.get(key);
      if (queued) {
        queued.since = now;
        return;
      }
      const target = targetsRef.current.find((t) => t.key === key);
      if (!target?.machineId || !target.listPath) return;
      const last = githubPrListRequestedAt(target.machineId, target.listPath);
      const delay =
        last === null ? 0 : Math.max(0, last + PR_TURN_REFRESH_MIN_INTERVAL_MS - now);
      const entry = { timer: 0, since: now };
      entry.timer = window.setTimeout(() => {
        turnRefreshes.current.delete(key);
        // Reuse a PR request only if it went out after the latest turn ended:
        // an earlier one may predate the PR that turn opened or merged.
        refreshProject(key, Date.now() - entry.since);
      }, delay);
      turnRefreshes.current.set(key, entry);
    },
    [refreshProject],
  );
  useEffect(() => {
    const queued = turnRefreshes.current;
    return () => {
      for (const { timer } of queued.values()) window.clearTimeout(timer);
      queued.clear();
    };
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      for (const [key, view] of viewsRef.current) {
        if (wantsPoll(view)) refreshProject(key, PR_CACHE_TTL_MS);
      }
    }, PR_POLL_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [refreshProject]);

  return { views, requestProjectRefresh };
}

export interface SidebarSessionsProps {
  /** The currently open session id — drives row highlight and clears the
      per-row navigation spinner once the route lands on it. */
  selectedInstanceId: string | null;
  /** Platform-specific side effects when a row is opened (mark reviewed /
      auto-review). The shared component already handles navigation + spinner +
      scroll persistence, so this is *only* the post-open bookkeeping. */
  onSessionOpened?: (instance: AgentInstanceResponse) => void;
  /** Called when something here opens a page, even the one already on screen, so
      a drawer over it can close. */
  onNavigate?: () => void;
  /** Called after a session is archived or deleted, so the caller can tear its
      terminals + persisted layout down (web). Desktop omits it. */
  onAfterCloseSession?: (instanceId: string) => void;
  /** Worktree sub-grouping + git RPCs. Desktop-local only; off on web where
      there is no reachable local daemon. */
  enableWorktrees?: boolean;
  /** ⌘1–⌘9 / ⌘] / ⌘[ / ⌘N session-switching shortcuts (desktop). */
  enableKeyboardShortcuts?: boolean;
  /** Page in more sessions as the list nears the bottom. On both web and
      desktop the backing store only returns the first page up front (50 rows),
      so without this a user with more sessions is capped at that first page. */
  enableInfiniteScroll?: boolean;
}

/**
 * The shared central region of both sidebars: the "Workspaces" header row
 * (Kanban + filter + new session), the grouped/collapsible session list, per-row hover actions
 * (archive + a three-dot menu) plus the right-click context menu, and the
 * rename/delete/worktree confirmation dialogs.
 *
 * The desktop and web sidebars wrap this with their own header + account areas.
 * Everything platform-specific rides in through the props above; the data itself
 * comes from `useAgentDashboard()`, which degrades gracefully in desktop-local
 * mode (local daemon server + local WS stream).
 */
export function SidebarSessions({
  selectedInstanceId,
  onSessionOpened,
  onNavigate,
  onAfterCloseSession,
  enableWorktrees = false,
  enableKeyboardShortcuts = false,
  enableInfiniteScroll = false,
}: SidebarSessionsProps) {
  const router = useRouter();
  const go = useCallback(
    (href: string) => {
      router.push(href);
      onNavigate?.();
    },
    [router, onNavigate],
  );
  const pathname = usePathname();
  // One shared clock for the whole list: liveness decays with elapsed time, so
  // rows must re-derive periodically rather than only on data changes.
  const livenessNow = useNow();
  const {
    recentInstances,
    isStoredList,
    isLoading,
    isLoadingMoreInstances,
    hasMoreInstances,
    activeOnly,
    setActiveOnly,
    refreshData,
    loadMoreInstances,
    api,
    updateInstanceStatus,
  } = useAgentDashboard();

  // Row hover actions reuse the shared session-operations hook. `togglePin`
  // doesn't refetch on its own, so we drive `refreshData`.
  const { togglePin, markAsComplete, archiveSessions, stopAllWork, renameSession, deleteSession } =
    useSessionOperations();
  const { copied: copiedSessionId, copy: copySessionId } = useCopyToClipboard();

  // Rename/delete confirmations reuse the shared dialogs, held locally.
  const [renameDialog, setRenameDialog] = useState({ open: false, sessionId: '', currentName: '' });
  // Share dialog (collaboration P4). Links are minted on the cloud backend, so
  // the logged-out desktop (local daemon only) has nothing to mint them with.
  const [shareTarget, setShareTarget] = useState<ShareTarget | null>(null);
  const [importTarget, setImportTarget] = useState<ImportTarget | null>(null);
  const canShare = !isDesktopLocal();
  const [deleteDialog, setDeleteDialog] = useState({ open: false, sessionId: '', sessionName: '' });
  const [resumingId, setResumingId] = useState<string | null>(null);

  const handleTogglePin = useCallback(async (instance: AgentInstanceResponse) => {
    await togglePin(instance.id, !instance.pinned_at);
    await refreshData();
  }, [togglePin, refreshData]);

  // Relaunch a stopped session from the sidebar, so a dead session doesn't have
  // to be opened to be revived.
  const handleResumeInstance = useCallback(async (instance: AgentInstanceResponse) => {
    if (resumingId) return;
    setResumingId(instance.id);
    try {
      await resumeSession(instance);
      await refreshData();
    } catch (error) {
      console.error('Failed to resume session:', error);
    } finally {
      setResumingId(null);
    }
  }, [resumingId, refreshData]);

  const archiveAndClose = useCallback(async (instanceId: string) => {
    const archived = await markAsComplete(instanceId, onAfterCloseSession);
    // Archiving closes the session's workspace: let the caller tear down its
    // terminals + persisted layout (both web and desktop wire this).
    onAfterCloseSession?.(instanceId);
    return archived;
  }, [markAsComplete, onAfterCloseSession]);

  // A session on a task still under way may ask what the task should become.
  const { requestArchive, archiveDialog } = useArchiveSession(archiveAndClose);
  const handleArchive = useCallback(
    (instance: AgentInstanceResponse) =>
      requestArchive({ id: instance.id, task_id: instance.task_id }),
    [requestArchive],
  );

  const handleDelete = useCallback(async (instanceId: string) => {
    await deleteSession(instanceId);
    onAfterCloseSession?.(instanceId);
  }, [deleteSession, onAfterCloseSession]);

  // Marks a reviewed session unread again (back to awaiting-input), restoring
  // the blue dot. Optimistic flip first, then the API call; WS reconciles.
  const handleUnread = useCallback(async (instance: AgentInstanceResponse) => {
    if (!api) return;
    updateInstanceStatus(instance.id, 'AWAITING_INPUT');
    try {
      await api.updateAgentStatus(instance.id, { status: 'AWAITING_INPUT' });
      await refreshData();
    } catch (error) {
      console.error(`Failed to mark ${instance.id} as unread:`, error);
    }
  }, [api, updateInstanceStatus, refreshData]);

  // File a session under another project, or under No project (null). Only
  // the grouping changes: the session keeps its folder, and a resume
  // relaunches there.
  const handleMoveToProject = useCallback(async (instance: AgentInstanceResponse, projectId: string | null) => {
    if (!api || (instance.project_id ?? null) === projectId) return;
    try {
      await api.updateAgentInstance(instance.id, { project_id: projectId });
      await refreshData();
    } catch (error) {
      console.error(`Failed to move ${instance.id} to another project:`, error);
    }
  }, [api, refreshData]);

  // "New project “<folder>”": a project of its own for the folder, then the
  // session moved into it.
  const handleMoveToNewProject = useCallback(async (instance: AgentInstanceResponse, folder: string) => {
    if (!api || !instance.machine_id) return;
    try {
      const project = await createProjectForFolder(api, {
        folder,
        machineId: instance.machine_id,
        gitRemoteUrl: instance.instance_metadata?.git_remote_url,
      });
      await handleMoveToProject(instance, project.id);
    } catch (error) {
      console.error(`Failed to create a project for ${folder}:`, error);
    }
  }, [api, handleMoveToProject]);

  // Filters + group-by, persisted to the same localStorage keys as before so
  // the two sidebars stay in sync. Read post-mount to keep SSR stable.
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(DEFAULT_STATUS_FILTER);
  const [agentFilter, setAgentFilter] = useState<string>('all');
  const [groupBy, setGroupBy] = useState<GroupBy>('project');
  // Split each project group by worktree. On by default: the branch rows are
  // where a session's checkout and its PR state show. A saved choice (only
  // ever written by the Display toggle) wins, so whoever turned it off keeps
  // the flat list.
  const [displayWorktrees, setDisplayWorktrees] = useState(true);
  const worktreesOn = enableWorktrees && displayWorktrees;
  // One section per machine at the top level (Display → Machines). Off by
  // default: the project list is the everyday view, this one is for looking
  // at a machine as a whole (one that went offline, a box being retired).
  const [displayMachines, setDisplayMachines] = useState(false);

  // Custom project order (drag-and-drop when grouped by project): the full
  // ranked list of project ids, first to last. The backend is the source of
  // truth (`PUT /projects/order`, per viewer), which is what makes the same
  // order show up in another browser and on mobile; the local pref is only
  // the first-paint seed — and the whole store on the logged-out desktop,
  // whose local daemon has no projects API. Mirrored in a ref because the
  // drag handlers read and write it between renders.
  const [projectOrder, setProjectOrder] = useState<string[]>([]);
  const projectOrderRef = useRef<string[]>([]);
  const applyProjectOrder = useCallback((next: string[]) => {
    projectOrderRef.current = next;
    setProjectOrder(next);
  }, []);
  const [draggingProject, setDraggingProject] = useState<string | null>(null);
  const draggingProjectRef = useRef<string | null>(null);

  useEffect(() => {
    const savedGroupBy = getPref<GroupBy>(GROUP_BY_STORAGE_KEY);
    if (savedGroupBy) setGroupBy(savedGroupBy);
    const savedAgent = getPref<string>(AGENT_FILTER_STORAGE_KEY);
    if (savedAgent) setAgentFilter(savedAgent);
    const savedOrder = readSavedProjectOrder();
    if (savedOrder) applyProjectOrder(savedOrder);
    const savedWorktrees = getPref<boolean>(DISPLAY_WORKTREE_STORAGE_KEY);
    if (typeof savedWorktrees === 'boolean') setDisplayWorktrees(savedWorktrees);
    const savedMachines = getPref<boolean>(DISPLAY_MACHINES_STORAGE_KEY);
    if (typeof savedMachines === 'boolean') setDisplayMachines(savedMachines);
    const filter = getPref<StatusFilter>(STATUS_FILTER_STORAGE_KEY) ?? DEFAULT_STATUS_FILTER;
    setStatusFilter(filter);
    setActiveOnly(filterWantsActiveOnly(filter));
  }, [setActiveOnly, applyProjectOrder]);

  const handleSetGroupBy = useCallback((value: GroupBy) => {
    setGroupBy(value);
    setPref(GROUP_BY_STORAGE_KEY, value);
  }, []);

  const handleSetStatusFilter = useCallback((value: StatusFilter) => {
    setStatusFilter(value);
    setPref(STATUS_FILTER_STORAGE_KEY, value);
    setActiveOnly(filterWantsActiveOnly(value));
  }, [setActiveOnly]);

  const handleSetAgentFilter = useCallback((value: string) => {
    setAgentFilter(value);
    setPref(AGENT_FILTER_STORAGE_KEY, value);
  }, []);

  const handleSetDisplayWorktrees = useCallback((value: boolean) => {
    setDisplayWorktrees(value);
    setPref(DISPLAY_WORKTREE_STORAGE_KEY, value);
  }, []);
  const handleSetDisplayMachines = useCallback((value: boolean) => {
    setDisplayMachines(value);
    setPref(DISPLAY_MACHINES_STORAGE_KEY, value);
  }, []);

  // Agent names present in the loaded list (submenu options).
  const agentNames = useMemo(() => distinctAgentNames(recentInstances), [recentInstances]);

  // The DB projects, by id — the source of truth for a group's name, icon, and
  // archived state (identity-unification §5a/§5b). The shared list
  // (`useProjects`), so a remount — desktop Settings swaps the sidebar out —
  // draws the cached rows on its first frame instead of a default icon per
  // group. Refetched when the set of linked project ids changes so an
  // auto-created project's name/icon appears and a just-archived one drops
  // out. Empty until the first load → grouping falls back to the path
  // basename (unchanged legacy behavior).
  const {
    projects: loadedProjects,
    isStored: isStoredProjects,
    mutate: mutateProjects,
  } = useProjects();
  const projectsById = useMemo(
    () => new Map((loadedProjects ?? []).map((p) => [p.id, p])),
    [loadedProjects],
  );
  // Where a session's "Project ▸" menu can file it. Empty on the logged-out
  // desktop (no projects API), which hides the item.
  const fileable = useMemo(() => fileableProjects(projectsById.values()), [projectsById]);
  const linkedProjectIds = useMemo(() => {
    const ids = new Set<string>();
    for (const instance of recentInstances) {
      if (instance.project_id) ids.add(instance.project_id);
    }
    return Array.from(ids).sort().join(',');
  }, [recentInstances]);
  // Whether the project order is synced through the backend. The logged-out
  // desktop only talks to its local daemon, which has no projects API at all,
  // so there the local pref stays the whole store exactly as before.
  const syncProjectOrder = !isDesktopLocal();
  // Saves still on the wire. A list refetch that races one (window focus,
  // route change) carries the pre-save order, so it must not be applied.
  const orderSavesInFlightRef = useRef(0);
  const persistProjectOrder = useCallback((ids: string[]) => {
    if (!api) return;
    orderSavesInFlightRef.current += 1;
    api
      .setProjectOrder(ids)
      .catch((err) => console.error('Failed to save project order:', err))
      .finally(() => {
        orderSavesInFlightRef.current -= 1;
      });
  }, [api]);

  // The list comes back ranked-first-then-recency, so the list *is* the
  // order — for projects the user never dragged that means recency, the same
  // order the Tasks board and the new-session picker show. Skipped mid-drag
  // and while a save is in flight so a refetch never yanks the groups out
  // from under the user.
  const legacyOrderImportedRef = useRef(false);
  const applyServerProjectOrder = useCallback((list: ProjectResponse[]) => {
    if (draggingProjectRef.current !== null || orderSavesInFlightRef.current > 0) return;
    const serverOrder = list.map((p) => p.id);
    if (!list.some((p) => p.position != null) && !legacyOrderImportedRef.current) {
      legacyOrderImportedRef.current = true;
      // One-time import of the pre-sync per-device order. Before the backend
      // held it, whatever this device had is the best guess at what the user
      // wants everywhere; it only ever runs while the backend has no order at
      // all, so a second device opened later never clobbers the first.
      const known = new Set(serverOrder);
      const legacy = (readSavedProjectOrder() ?? []).filter((key) => known.has(key));
      if (legacy.length > 0) {
        const ranked = new Set(legacy);
        applyProjectOrder([...legacy, ...serverOrder.filter((id) => !ranked.has(id))]);
        persistProjectOrder(legacy);
        return;
      }
    }
    applyProjectOrder(serverOrder);
    cacheProjectOrder(serverOrder);
  }, [applyProjectOrder, persistProjectOrder]);

  // Every list that arrives carries the server's order, the cached one a
  // remount starts from included (a drop reorders the cache too, below). The
  // copy from an earlier visit doesn't: the order may have been set since.
  useEffect(() => {
    if (loadedProjects && !isStoredProjects && syncProjectOrder) {
      applyServerProjectOrder(loadedProjects);
    }
  }, [loadedProjects, isStoredProjects, syncProjectOrder, applyServerProjectOrder]);

  // Window focus (an edit in another tab or window) revalidates through SWR,
  // and Settings writes its mutations into the shared list.
  const refreshProjects = useCallback(() => {
    void mutateProjects();
  }, [mutateProjects]);
  useEffect(() => {
    refreshProjects();
    // Re-run when a session's project link appears/changes (linkedProjectIds)
    // and on navigation (pathname), which picks up what nothing writes into the
    // shared list: a background git-avatar seed, an edit on another device.
    // The image <img src> is cache-busted by the project's updated_at, so a
    // refetched row reloads the picture.
  }, [refreshProjects, linkedProjectIds, pathname]);

  // Other people's sessions this user can see. One fetch feeds both
  // "Shared with me" and the Team rows of the projects listed as their own;
  // a grant change on the relay refetches the projects too, so a project
  // shared a moment ago shows up without a reload. Cloud only — the logged-out
  // desktop has no account for anyone to share with.
  const shared = useSharedSessions({ api: canShare ? api : null, onAccessChanged: refreshProjects });
  const refreshShared = shared.refresh;
  // Other people's sessions in the projects listed here — your own, or shared
  // ones you added — shown under each project's collapsed Team row, never
  // mixed in with yours (see team-sessions.ts for why), through the same
  // Status and Agent filters as yours. Project view only: the time and status
  // views are a list of your own work.
  const teamByProject = useMemo(
    () =>
      groupBy === 'project'
        ? teamSessionsByProject(shared.instances, projectsById, (i) =>
            matchesSessionFilters(i, statusFilter, agentFilter),
          )
        : new Map<string, AgentInstanceResponse[]>(),
    [groupBy, shared.instances, projectsById, statusFilter, agentFilter],
  );
  // Follow the open ones live: their frames reach this socket only through
  // the relay's watcher rooms. Bounded — the relay caps watches per
  // connection, so a finished session shown under Archived or All takes none.
  const watchedSharedIds = useMemo(
    () =>
      [...teamByProject.values()]
        .flat()
        .filter((i) => !CLOSED_STATUSES.has(i.status))
        .slice(0, 50)
        .map((i) => i.id),
    [teamByProject],
  );
  useWatchInstances(watchedSharedIds);

  const handleSetFollowed = useCallback(
    async (project: ProjectResponse, followed: boolean) => {
      if (!api) return;
      void mutateProjects(
        (list) => list?.map((p) => (p.id === project.id ? { ...p, followed } : p)),
        { revalidate: false },
      );
      try {
        await api.setProjectFollowed(project.id, followed);
      } catch (err) {
        console.error('Failed to update the sidebar:', err);
      } finally {
        refreshProjects();
      }
    },
    [api, mutateProjects, refreshProjects],
  );
  const [leavingProject, setLeavingProject] = useState<ProjectResponse | null>(null);

  // Archive a project → it (and its sessions) leave every device's sidebar
  // (§5b). Optimistically drop it locally, then reconcile from the server.
  const handleArchiveProject = useCallback(
    async (projectId: string) => {
      if (!api) return;
      void mutateProjects(
        (list) => list?.map((p) => (p.id === projectId ? { ...p, is_archived: true } : p)),
        { revalidate: false },
      );
      try {
        await api.updateProject(projectId, { is_archived: true });
      } catch (err) {
        console.error('Failed to archive project:', err);
      } finally {
        refreshProjects();
      }
    },
    [api, mutateProjects, refreshProjects],
  );

  const { profiles: agentProfiles, byId: agentProfilesById, loaded: agentsLoaded } = useAgentProfiles();
  const { agents, workspaces, drawnUnderAgent } = useMemo(
    () => splitAgentSessions(recentInstances, agentsLoaded ? agentProfiles : null),
    [recentInstances, agentProfiles, agentsLoaded],
  );

  // Worktree display is applied in a second pass (renderLayout) with live git
  // data, so grouping itself stays a pure function of the sessions.
  const sidebarGroups = useMemo(
    () =>
      withEmptyProjectGroups(
        withTeamOnlyGroups(
          groupSessions(workspaces, statusFilter, groupBy, agentFilter, projectOrder, projectsById),
          teamByProject,
          projectOrder,
          projectsById,
        ),
        groupBy === 'project' ? loadedProjects ?? [] : [],
        workspaces,
        projectOrder,
        activeOnly,
      ),
    [
      workspaces,
      statusFilter,
      groupBy,
      agentFilter,
      projectOrder,
      projectsById,
      teamByProject,
      loadedProjects,
      activeOnly,
    ],
  );

  // The groups keep every session of theirs (removing a worktree has to know
  // all that ran in it); the ones drawn under their starter are left out where
  // a group draws its rows. Grouped by status, each stays with its own status.
  const started = useMemo(
    () =>
      groupStartedSessions(
        groupBy === 'status' ? [] : sidebarGroups.flatMap((group) => group.instances),
        drawnUnderAgent,
      ),
    [groupBy, sidebarGroups, drawnUnderAgent],
  );

  // Bumped after a worktree is removed so the per-project git views refetch
  // immediately instead of waiting for the next window focus.
  const [gitViewNonce, setGitViewNonce] = useState(0);

  // Per-project git worktree lists + main branch, fetched only when worktree
  // display is on. Empty targets = no RPCs (so web, with worktrees off, never
  // reaches for a daemon it can't talk to).
  const worktreeTargets = useMemo(
    () =>
      // Runs on web too: `git worktree list` goes over the RPC relay to the
      // session's machine (the same path the new-session worktree picker uses),
      // so a worktree with no sessions yet still surfaces. A failed/offline
      // fetch degrades to the session-derived split (the hook catches errors),
      // so this never blocks the sidebar.
      !worktreesOn || groupBy !== 'project'
        ? []
        : sidebarGroups
            .filter((g) => g.key !== 'PINNED' && g.label !== null && g.instances.length > 0)
            // One per machine the project's sessions ran on: each machine has
            // its own checkouts, and a list from one can't speak for another.
            .flatMap((g) =>
              splitProjectByMachine(g.instances)
                .filter((m) => m.machineId !== null)
                .map((m) => {
                  // From the repo's main checkout, not the newest session's
                  // cwd (a worktree whose folder is gone can't host the git
                  // call), and from the repo the worktree sessions belong to:
                  // a project that also holds sessions of another repo must
                  // not list from that one.
                  const { listPath, mainPath, worktreePaths } = worktreeListingTarget(m.instances);
                  return {
                    key: gitViewKey(g.key, m.machineId),
                    machineId: m.machineId,
                    listPath,
                    mainPath,
                    worktreePaths,
                  };
                }),
            ),
    [sidebarGroups, worktreesOn, groupBy],
  );
  const { views: projectGitViews, requestProjectRefresh } = useProjectWorktrees(
    worktreeTargets,
    gitViewNonce,
  );

  // A session ending a turn is when an agent has typically just run `gh pr
  // create` or `gh pr merge`, or switched a branch, while the user watched, so
  // no focus event comes to refresh the row. Refresh that session's repo only:
  // no other repo changed. The hook throttles per repo.
  const lastStatusRef = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    const prev = lastStatusRef.current;
    const next = new Map<string, string>();
    for (const inst of recentInstances) {
      next.set(inst.id, inst.status);
      const before = prev.get(inst.id);
      if (
        before !== undefined &&
        WORKING_STATUSES.has(before) &&
        !WORKING_STATUSES.has(inst.status)
      ) {
        requestProjectRefresh(gitViewKey(projectGroupKey(inst), inst.machine_id ?? null));
      }
    }
    lastStatusRef.current = next;
  }, [recentInstances, requestProjectRefresh]);

  // Set while a worktree deletion waits for confirmation. Confirming clears it
  // at once and the removal runs in the background; a failure sets it again
  // with the error.
  const [worktreeDelete, setWorktreeDelete] = useState<(WorktreeToRemove & {
    /** The worktree's open sessions, with their tasks for Settings → Tasks. */
    sessions: { id: string; task_id: string | null }[];
    hasSession: boolean;
    isDirty: boolean;
    /** Git already has no checkout at this folder (see WorktreeSessionGroup). */
    missing: boolean;
    error: string | null;
  }) | null>(null);

  // Worktrees whose removal is in flight, by normalized folder path. They are
  // left out of the rendered layout so the group vanishes on click rather than
  // after the round-trips. `settled` flips once the daemon has answered; the
  // entry is only dropped when a fresh git view no longer lists the folder,
  // which is what keeps the group from flashing back in the gap between the
  // daemon's reply and the refetch that reflects it.
  // Keyed by `checkoutKey(machine, path)`: two machines can each have a
  // checkout at the same `~/…` path.
  const [removingWorktrees, setRemovingWorktrees] = useState<
    ReadonlyMap<string, { settled: boolean }>
  >(new Map());
  const setWorktreeRemoving = useCallback(
    (machineId: string, path: string, settled: boolean | null) => {
      const key = checkoutKey(machineId, path);
      setRemovingWorktrees((prev) => {
        const next = new Map(prev);
        if (settled === null) next.delete(key);
        else next.set(key, { settled });
        return next;
      });
    },
    [],
  );

  const { closeTerminalsIn } = useTerminalSessions();
  // The daemon keeps the branch on remove, so commits survive; only the checkout
  // is deleted. The RPC runs from the repo's main checkout (`repoDir`), never
  // from the worktree itself — a folder that is already gone can't host git
  // (that was the `not_a_repo` users hit after the session had been archived).
  // When git already has no checkout there (`missing`), a refusal is not a
  // failure: the folder is gone, which is exactly what "Delete" promised, so
  // the user sees the same outcome either way. The daemon answers as soon as
  // the folder is renamed away and unregistered (it reclaims the files in the
  // background), so this is quick; bump the git-view nonce so the removed
  // worktree drops off the list.
  const performWorktreeRemove = useCallback(
    async (target: WorktreeToRemove, { force, missing }: { force: boolean; missing: boolean }) => {
      const { machineId, repoDir, path, homeDir } = target;
      setWorktreeRemoving(machineId, path, false);
      try {
        await rpcGitWorktreeRemove(machineId, repoDir ?? path, path, force);
      } catch (e) {
        if (!missing) {
          setWorktreeRemoving(machineId, path, null);
          throw e;
        }
      }
      setWorktreeRemoving(machineId, path, true);
      setGitViewNonce((n) => n + 1);
      leaveWorktree(target);
      const folder = { machineId, path: canonicalPath(path, homeDir) };
      closeTerminalsIn(folder);
      forgetWorkspacesIn(window.localStorage, folder);
    },
    [setWorktreeRemoving, closeTerminalsIn],
  );

  // Retire settled removals once no git view of that machine lists the folder
  // any more (either spelling: git's absolute path or the daemon's `~/…`
  // display path).
  useEffect(() => {
    if (removingWorktrees.size === 0) return;
    const listed = new Set<string>();
    for (const target of worktreeTargets) {
      const view = projectGitViews.get(target.key);
      if (!view || !target.machineId) continue;
      for (const w of view.worktrees ?? []) {
        listed.add(checkoutKey(target.machineId, normalizeWorktreePath(w.path)));
        if (w.display_path) {
          listed.add(checkoutKey(target.machineId, normalizeWorktreePath(w.display_path)));
        }
      }
    }
    const done = Array.from(removingWorktrees).filter(
      ([key, { settled }]) => settled && !listed.has(key),
    );
    if (done.length === 0) return;
    setRemovingWorktrees((prev) => {
      const next = new Map(prev);
      for (const [key] of done) next.delete(key);
      return next;
    });
  }, [projectGitViews, removingWorktrees, worktreeTargets]);

  const deleteOrConfirmWorktree = useCallback(
    async (target: WorktreeToRemove & { missing: boolean }) => {
      const { machineId, path, missing } = target;
      let checkoutRef = target.checkoutRef;
      // Not the row's own sessions: pinned ones and ones the filters hide run
      // here too.
      const sessions = recentInstances
        .filter(
          (i) =>
            !i.owner &&
            i.machine_id === machineId &&
            !CLOSED_STATUSES.has(i.status) &&
            relativeSubpath(i.project ?? '', path, i.home_dir) !== null,
        )
        .map((i) => ({ id: i.id, task_id: i.task_id ?? null }));
      const hasSession = sessions.length > 0;
      let isDirty = false;
      // A folder git no longer has can't be probed — and has nothing to lose,
      // so it counts as clean and takes the same paths a clean worktree does.
      let statusKnown = missing;
      if (!missing) {
        try {
          const status = await rpcGitStatus(machineId, path);
          isDirty =
            status.staged.length + status.unstaged.length + status.untracked.length > 0;
          // The row is only as fresh as the last look at the repo.
          const current = checkoutRefOfStatus(status);
          if (current.kind !== 'branch') checkoutRef = current;
          statusKnown = true;
        } catch {
          statusKnown = false;
        }
      }
      // Off a branch, commits (or a rebase) can exist nowhere but here.
      const losesCommits = !missing && checkoutRef.kind !== 'branch';
      let error: string | null = null;
      if (!hasSession && statusKnown && !isDirty && !losesCommits) {
        try {
          await performWorktreeRemove(target, { force: false, missing });
          return;
        } catch (e) {
          // A race (turned dirty) or a submodule refusal — fall through to the
          // confirm dialog, which shows the reason rather than failing silently.
          error = e instanceof Error ? e.message : 'Failed to delete worktree';
        }
      }
      setWorktreeDelete({ ...target, checkoutRef, sessions, hasSession, isDirty, error });
    },
    [performWorktreeRemove, recentInstances],
  );

  const deletesInFlightRef = useRef(new Set<string>());
  const requestWorktreeDelete = useCallback(
    async (target: Parameters<typeof deleteOrConfirmWorktree>[0]) => {
      const key = checkoutKey(target.machineId, target.path);
      if (deletesInFlightRef.current.has(key)) return;
      deletesInFlightRef.current.add(key);
      try {
        await deleteOrConfirmWorktree(target);
      } finally {
        deletesInFlightRef.current.delete(key);
      }
    },
    [deleteOrConfirmWorktree],
  );

  const confirmWorktreeDelete = useCallback(async () => {
    if (!worktreeDelete) return;
    const target = worktreeDelete;
    const { machineId, path, sessions, missing } = target;
    // Before the round-trips, not after: nothing here is worth watching a
    // spinner for.
    setWorktreeDelete(null);
    setWorktreeRemoving(machineId, path, false);
    leaveWorktree(target);
    try {
      // All of the worktree's sessions in one parallel round-trip (they used to
      // go one at a time, each with a full list refresh — that was the wait that
      // grew with every open terminal). Archiving closes each session's
      // workspace, so tear its terminals + layout down as Archive does.
      for (const id of await archiveSessions(sessions)) onAfterCloseSession?.(id);
      void refreshData();
      await performWorktreeRemove(target, { force: true, missing });
    } catch (e) {
      const error = e instanceof Error ? e.message : 'Failed to delete worktree';
      setWorktreeRemoving(machineId, path, null);
      setWorktreeDelete({ ...target, error });
    }
  }, [
    worktreeDelete,
    performWorktreeRemove,
    archiveSessions,
    onAfterCloseSession,
    refreshData,
    setWorktreeRemoving,
  ]);

  const handleProjectDragStart = useCallback((key: string) => {
    draggingProjectRef.current = key;
    setDraggingProject(key);
  }, []);

  // Move the dragged project group to just before or after the hovered one,
  // by which half of it the pointer is over (live, on every dragover). Only
  // the groups on screen move; the merge keeps every off-screen project's
  // rank, so a drag with a status filter on never resets the hidden ones to
  // recency.
  const handleProjectDragOver = useCallback((overKey: string, after: boolean) => {
    const dragging = draggingProjectRef.current;
    if (dragging === null) return;
    const rendered = sidebarGroups
      .filter((g) => g.key !== 'PINNED' && g.label !== null)
      .map((g) => g.key);
    const nextRendered = moveRenderedKey(rendered, dragging, overKey, after);
    if (nextRendered) applyProjectOrder(mergeRenderedOrder(projectOrderRef.current, nextRendered));
  }, [sidebarGroups, applyProjectOrder]);

  // Persist on drop: locally always, and to the backend when signed in. Only
  // DB projects can be ranked server-side — a basename group (a session with
  // no project link) keeps its slot on this device only.
  const handleProjectDragEnd = useCallback(() => {
    draggingProjectRef.current = null;
    setDraggingProject(null);
    const order = projectOrderRef.current;
    cacheProjectOrder(order);
    if (syncProjectOrder) {
      const ranked = order.filter((key) => projectsById.has(key));
      persistProjectOrder(ranked);
      // The shared list too, or a remount would apply the pre-drop order from
      // the cache until the next refetch.
      void mutateProjects((list) => list && rankProjects(list, ranked), { revalidate: false });
    }
  }, [syncProjectOrder, persistProjectOrder, projectsById, mutateProjects]);

  // Collapsible groups: clicking a group label hides/shows its sessions.
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  // Grouped by project, the rows that are workspaces (a project without
  // worktrees, and each checkout of one with them) start collapsed, and every
  // group stays as the user left it across restarts. Time and status groups
  // start open and forget.
  const workspaceRows = groupBy === 'project';
  const [collapseOverrides, setCollapseOverrides] = useState<CollapseOverrides>(() =>
    parseCollapseOverrides(getPref<unknown>(SIDEBAR_COLLAPSE_PREF)),
  );
  const isGroupCollapsedAt = (key: string, workspaceRow: boolean): boolean =>
    workspaceRows ? isRowCollapsed(collapseOverrides, key, workspaceRow) : collapsedGroups.has(key);
  const toggleRow = useCallback(
    (key: string, collapsedByDefault: boolean) => {
      const next = toggleRowCollapsed(collapseOverrides, key, collapsedByDefault);
      setCollapseOverrides(next);
      setPref(SIDEBAR_COLLAPSE_PREF, next);
    },
    [collapseOverrides],
  );
  const toggleGroupCollapsed = useCallback(
    (key: string, workspaceRow: boolean) => {
      if (workspaceRows) {
        toggleRow(key, workspaceRow);
        return;
      }
      setCollapsedGroups((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    },
    [workspaceRows, toggleRow],
  );

  // Team rows start collapsed; the ones opened are remembered per project.
  const [expandedTeams, setExpandedTeams] = useState<Set<string>>(() => {
    const saved = getPref<unknown>(TEAM_EXPANDED_STORAGE_KEY);
    return new Set(Array.isArray(saved) ? saved.filter((k): k is string => typeof k === 'string') : []);
  });
  const toggleTeamExpanded = useCallback((projectId: string) => {
    setExpandedTeams((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  }, []);
  useEffect(() => {
    setPref(TEAM_EXPANDED_STORAGE_KEY, [...expandedTeams]);
  }, [expandedTeams]);

  // Scroll persistence across session navigations (restored after data loads).
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [navigatingId, setNavigatingId] = useState<string | null>(null);
  const isLoadingFirst = isLoading && recentInstances.length === 0;
  const revealClass = useRevealClass(isLoadingFirst);
  const [, startTransition] = useTransition();

  const openSession = useCallback((instance: AgentInstanceResponse) => {
    if (navigatingId) return;
    if (scrollContainerRef.current) {
      try {
        sessionStorage.setItem('sidebarScrollTop', String(scrollContainerRef.current.scrollTop));
      } catch {
        // sessionStorage unavailable — scroll just won't be restored.
      }
    }
    setNavigatingId(instance.id);
    startTransition(() => {
      go(`/dashboard/sessions/${instance.id}`);
    });
    // The session already in view: no navigation, but its workspace tab (if
    // closed or behind another) comes back to the front.
    requestOpenSession(instance.id);
    // Platform side effect (mark reviewed / auto-review) runs after navigation
    // is scheduled; order doesn't matter for the optimistic status flip. Not
    // for a session someone shared with us: its review state is the owner's.
    if (!instance.owner) onSessionOpened?.(instance);
  }, [navigatingId, go, onSessionOpened]);

  const lastFocusedChatOr = useCallback(
    (latest: AgentInstanceResponse): AgentInstanceResponse => {
      const storage = typeof window === 'undefined' ? null : window.localStorage;
      const layout = storage ? loadLayout(storage, workspaceOfRow(latest).key) : null;
      const savedId = layout ? focusedChatId(layout) : null;
      const saved = savedId ? recentInstances.find((i) => i.id === savedId) : undefined;
      return saved && !CLOSED_STATUSES.has(saved.status) ? saved : latest;
    },
    [recentInstances],
  );

  const openWorkspace = useCallback(
    ({ waiting, latest }: { waiting: AgentInstanceResponse | null; latest: AgentInstanceResponse }) => {
      // A session waiting for you is what the row's blue dot points at: the
      // newest one opens (as a tab, beside those left open) instead.
      if (waiting) {
        openSession(waiting);
        return;
      }
      openSession(lastFocusedChatOr(latest));
    },
    [lastFocusedChatOr, openSession],
  );

  // Clear the navigation spinner once the route lands on the opened session.
  useEffect(() => {
    if (navigatingId && selectedInstanceId === navigatingId) setNavigatingId(null);
  }, [selectedInstanceId, navigatingId]);

  // Restore the saved scroll position ONCE, after the list first loads. Guarded
  // by a ref so subsequent `recentInstances` changes never touch scrollTop:
  // live WS `instance-update` frames replace the array on every status/message
  // tick, pagination appends a page, and refreshData() re-toggles `isLoading` —
  // without this guard each of those would snap the list back to the saved
  // position, reading as a constant auto-scroll-to-top. The sidebar is a
  // persistent App-Router layout, so once restored the DOM keeps its own scroll
  // across session navigations; we only need to seed it on the initial mount.
  const didRestoreScrollRef = useRef(false);
  useEffect(() => {
    if (didRestoreScrollRef.current) return;
    const container = scrollContainerRef.current;
    // Wait for the first page of rows so the saved offset has content to land on.
    if ((isLoading && !isStoredList) || !container || recentInstances.length === 0) return;
    didRestoreScrollRef.current = true;
    try {
      const saved = sessionStorage.getItem('sidebarScrollTop');
      if (saved) container.scrollTop = parseInt(saved, 10);
    } catch {
      // sessionStorage unavailable — nothing to restore.
    }
  }, [isLoading, isStoredList, recentInstances]);

  // A project whose sessions ran on two or more machines labels its rows with
  // the machine; only then is the machine list worth fetching.
  const { id: localMachineId } = useLocalMachineId();
  const anyProjectSpansMachines = useMemo(
    () =>
      groupBy === 'project' &&
      sidebarGroups.some((g) => g.key !== 'PINNED' && spansMachines(g.instances)),
    [sidebarGroups, groupBy],
  );
  // The Machines view follows its toggle alone, whatever the loaded sessions
  // are: tied to them, the list would regroup on its own as a session was
  // archived, a page loaded or the status filter changed.
  const machinesViewOn = displayMachines;
  const { machines: machineRows, mutate: mutateMachines } = useMachines(
    anyProjectSpansMachines || machinesViewOn || started.spansMachines,
  );
  // Always read, unlike `machineRows`: a project's menu offers its import by
  // which of the user's machines can do it now.
  const { machines: ownMachines } = useMachines();
  const machineLabel = useMemo(() => machineLabeler(machineRows), [machineRows]);

  // Not `openSession`: the new chat is what shows, so the session the workspace
  // opens through was not looked at and keeps its blue dot.
  const startSession = useCallback(
    ({ workspaceFolders, fallbackHref, followsLastWorktreePick = false }: NewSessionStart) => {
      // A new worktree has no workspace to open a chat in yet.
      const inNewWorktree = followsLastWorktreePick && loadPersistedSelection().lastWorktree?.mode === 'new';
      const session = inNewWorktree
        ? null
        : sessionForNewChat(recentInstances, workspaceFolders, machineRows ?? [], Date.now());
      if (!session) {
        go(fallbackHref);
        return;
      }
      if (requestNewChat(workspaceOfRow(session).key)) {
        onNavigate?.();
        return;
      }
      const { id } = lastFocusedChatOr(session);
      arriveWithNewChat(id);
      go(`/dashboard/sessions/${id}`);
    },
    [recentInstances, machineRows, go, onNavigate, lastFocusedChatOr],
  );

  const openAgent = useCallback(
    ({ profile, chat }: AgentRow) => {
      if (chat) openSession(chat);
      else go(agentChatPath(profile));
    },
    [openSession, go],
  );
  const startAgentChat = useCallback(({ profile }: AgentRow) => go(agentNewChatPath(profile)), [go]);
  const [creatingAgent, setCreatingAgent] = useState(false);
  const [deletingAgent, setDeletingAgent] = useState<AgentProfile | null>(null);
  const chatAgentId = pathname?.match(/^\/dashboard\/agents\/([^/]+)\/chat$/)?.[1] ?? null;
  const confirmDeleteAgent = (profile: AgentProfile) => {
    const isOpen = profile.id === chatAgentId || (!!selectedInstanceId && selectedInstanceId === profile.chat_session_id);
    if (isOpen) go('/dashboard/agents');
    void deleteAgent(profile);
  };

  // The order of the Machines view's sections. The machine list carries it
  // (`PUT /machines/order`, the owner's drag), so it is the same on every
  // device; while nothing is ranked, this computer leads. Session activity
  // and a machine going offline never move a section. The draft is the order
  // mid-drag and until its save lands, so a refetch that races the save
  // (window focus) can't pull the sections back. Mirrored in a ref because
  // the drag handlers read and write it between renders.
  const savedMachineOrder = useMemo(
    () => machineSectionOrder(machineRows, localMachineId),
    [machineRows, localMachineId],
  );
  const [machineOrderDraft, setMachineOrderDraft] = useState<string[] | null>(null);
  const machineOrderDraftRef = useRef<string[] | null>(null);
  const applyMachineOrderDraft = useCallback((next: string[] | null) => {
    machineOrderDraftRef.current = next;
    setMachineOrderDraft(next);
  }, []);
  const machineOrder = machineOrderDraft ?? savedMachineOrder;
  const [draggingMachine, setDraggingMachine] = useState<string | null>(null);
  const draggingMachineRef = useRef<string | null>(null);
  const machineSavesInFlightRef = useRef(0);

  // Second pass over the pure groups: fold in live git data to build the
  // rendered worktree layout. A project splits only when worktree display is on
  // and git reports ≥1 worktree; otherwise it stays flat. `section` is the
  // machine whose section the group sits in, in the Machines view.
  const buildEntry = useCallback(
    (group: SessionGroup, section: { machineId: string | null } | null) => {
      const { key, label, instances } = group;
      const isDraggableProject =
        groupBy === 'project' && key !== 'PINNED' && label !== null;
      // Someone else's project: its folder is on their machine, so there is
      // nowhere here to start a session in. A project of the user's own team
      // is theirs to work in: each member has their own checkout. Not for a
      // team viewer, who reads the team's work but does not run sessions in it.
      const dbProject = groupBy === 'project' ? projectsById.get(key) : undefined;
      const foreignProject =
        !!dbProject?.owner &&
        !(isOwnTeamProject(dbProject) && projectRoleAtLeast(dbProject.role, 'editor'));
      const flatDirectory =
        isDraggableProject && !foreignProject ? instances[0]?.project ?? null : null;
      // A project with a folder linked on any machine starts by id, so the
      // new-session page picks an online machine that has it (this computer
      // first, then the newest session's machine, passed along) and opens
      // its folder there. The newest session's folder would be a path on
      // whichever machine ran it. Kept for a project linked nowhere, which
      // has nothing else to go on.
      const linkedAnywhere = !!dbProject && dbProject.directories.length > 0;
      // No one's session is in this project (withEmptyProjectGroups added
      // it): the row starts one there instead of collapsing nothing, and the
      // new-session page picks the project's folder per machine.
      const teamSessionCount = section === null ? (teamByProject.get(key)?.length ?? 0) : 0;
      const empty =
        isDraggableProject && !foreignProject && instances.length === 0 && teamSessionCount === 0;
      const own = started.own(instances);
      // All its sessions are drawn under starters elsewhere. The row stays for
      // a project that would be listed without sessions too, and opens them.
      const drawnElsewhere =
        isDraggableProject &&
        linkedAnywhere &&
        instances.length > 0 &&
        own.length === 0 &&
        teamSessionCount === 0;
      // A project's sessions by machine. Two or more machines: each machine's
      // checkouts are rows of their own, and every row names its machine.
      const machineGroups =
        isDraggableProject && !empty
          ? splitProjectByMachine(instances, localMachineId)
          : [{ machineId: instances[0]?.machine_id ?? null, instances }];
      const multiMachine = machineGroups.length > 1;
      // In a machine's section (the Machines view), "+" starts on that
      // machine: in the project's folder there, else its newest session's.
      const sectionStart = (fallback: string | null): NewSessionStart | null => {
        if (!section?.machineId || !isDraggableProject || foreignProject) return null;
        const { machineId } = section;
        const linked = dbProject?.directories.find((d) => d.machine_id === machineId)?.local_path;
        const directory = linked ?? fallback;
        if (!directory) return null;
        return {
          fallbackHref: newSessionHref({ directory, machineId, worktree: 'last' }),
          workspaceFolders: [{ machineId, path: directory }],
          followsLastWorktreePick: true,
        };
      };
      const projectStart = (directory: string | null, machineId: string | null): NewSessionStart | null => {
        if (!directory) return null;
        if (linkedAnywhere) {
          return {
            fallbackHref: newSessionHref({ projectId: key, recentMachineId: instances[0]?.machine_id }),
            workspaceFolders: dbProject.directories.map((d) => ({ machineId: d.machine_id, path: d.local_path })),
            followsLastWorktreePick: true,
          };
        }
        return {
          fallbackHref: newSessionHref({ directory, machineId, worktree: 'last' }),
          workspaceFolders: machineId ? [{ machineId, path: directory }] : [],
          followsLastWorktreePick: true,
        };
      };
      const notSplit = {
        group,
        isDraggableProject,
        split: false,
        empty,
        drawnElsewhere,
        // Flat rows of a project that spans machines say which machine.
        machineBadges: multiMachine && spansMachines(own),
        newSession: section
          ? sectionStart(flatDirectory)
          : empty
            ? { fallbackHref: newSessionHref({ projectId: key }), workspaceFolders: [] }
            : projectStart(flatDirectory, instances[0]?.machine_id ?? null),
        subs: [] as RenderedSubGroup[],
      };

      // An empty project lists no worktree rows. Checked before the git view
      // because that view outlives the project's last session until the next
      // fetch: read here, an archive would show the session-less worktree
      // rows for a moment before the row settled into "+".
      if (!worktreesOn || groupBy !== 'project' || label === null || key === 'PINNED' || empty)
        return notSplit;

      // Per machine: its git view (none for sessions without a machine),
      // and its sessions split into main checkout and worktrees by it.
      const perMachine = machineGroups.map((m) => {
        const view = m.machineId ? projectGitViews.get(gitViewKey(key, m.machineId)) : undefined;
        const { mainInstances, worktrees: allWorktrees } = splitProjectByWorktree(
          m.instances,
          view?.worktrees ?? null,
          view?.judgeable,
        );
        // A worktree being deleted is gone from the user's point of view the
        // moment they confirmed; its (archived) sessions go with it.
        const machineId = m.machineId;
        const worktrees =
          removingWorktrees.size === 0 || !machineId
            ? allWorktrees
            : allWorktrees.filter((w) => !removingWorktrees.has(checkoutKey(machineId, w.path)));
        return { ...m, view, mainInstances, worktrees };
      });

      // No worktrees on any machine → nothing to sub-group: render the
      // project flat rather than a lone "main" bucket. This also stops a
      // non-git folder (whose `git status` yields no branch) from showing a
      // spurious "main" header.
      if (perMachine.every((m) => m.worktrees.length === 0)) return notSplit;

      const subs: RenderedSubGroup[] = [];
      for (const { machineId, instances: machineInstances, view, mainInstances, worktrees } of perMachine) {
        const rowMachineLabel = multiMachine ? machineLabel(machineId) : null;
        // A one-machine project keeps the keys it always had (collapse state).
        const subKey = multiMachine ? `${key}::${machineId ?? ''}` : key;
        const mainDirectory = machineInstances.find((i) => !i.worktree_name)?.project ?? null;
        // Every worktree RPC runs from the main checkout of the repo the
        // worktrees belong to: the `repo_root` the daemon stamped on a
        // worktree session at registration, else a main-checkout session's
        // cwd. Not the newest main-checkout session's cwd first: in a project
        // that also holds sessions of another repo it can be that repo, which
        // has none of these worktrees to remove or to start a session in.
        const repoDirectory = worktreeListingTarget(machineInstances).repoRoot ?? mainDirectory;
        const homeDir = machineInstances.find((i) => i.home_dir)?.home_dir;
        const folderAt = (path: string | null) =>
          path && !foreignProject ? { machineId, path: canonicalPath(path, homeDir) } : null;
        const startAt = (
          directory: string | null,
          worktree?: { path: string; branch?: string },
        ): NewSessionStart | null => {
          if (!directory || foreignProject) return null;
          return {
            fallbackHref: newSessionHref({
              directory,
              machineId,
              worktreePath: worktree?.path,
              worktreeBranch: worktree?.branch,
            }),
            workspaceFolders: machineId ? [{ machineId, path: worktree?.path ?? directory }] : [],
          };
        };
        const prs = view?.prs ?? {};
        const mainRef = view?.mainRef ?? null;
        if (started.own(mainInstances).length > 0) {
          subs.push({
            key: `${subKey}::__main__`,
            label: mainRef ? checkoutRefLabel(mainRef) : 'main',
            checkoutRef: mainRef ?? undefined,
            instances: mainInstances,
            newSession: startAt(mainDirectory),
            folder: folderAt(mainDirectory),
            machineLabel: rowMachineLabel,
            missing: false,
            remove: null,
            // The default branch rarely has a PR of its own; when it does
            // (a release branch checked out as main) it labels correctly.
            pr: prForCheckout(prs, { branch: mainRef ? checkoutRefBranch(mainRef) : '' }),
          });
        }
        for (const w of worktrees) {
          const checkoutRef = checkoutRefOf(w);
          // The branch the user sees it on: a worktree mid-rebase is still on
          // its branch, for the "+" preselect and the PR lookup alike.
          const branch = checkoutRefBranch(checkoutRef);
          subs.push({
            // Keyed on the folder, like the group itself: a branch switch
            // inside the worktree relabels the row without resetting its
            // collapse state.
            key: `${subKey}::wt::${w.path}`,
            label: checkoutRefLabel(checkoutRef),
            checkoutRef,
            instances: w.instances,
            newSession: w.missing
              ? null
              : startAt(repoDirectory, { path: w.path, branch: branch || undefined }),
            folder: folderAt(w.path),
            machineLabel: rowMachineLabel,
            worktreeBranch: branch || undefined,
            missing: w.missing,
            // Any real linked worktree is removable (the daemon confines
            // removal to actual worktrees of the repo, not just managed
            // ones); we only need a reachable machine to route the RPC to —
            // so this works on web over the relay, not just desktop. An
            // offline machine just makes the delete RPC reject, surfaced to
            // the user. Without a known main checkout the worktree's own path
            // is the best cwd left.
            remove: machineId
              ? {
                  machineId,
                  repoDir: repoDirectory,
                  path: w.path,
                  homeDir: homeDir ?? null,
                  checkoutRef,
                }
              : null,
            pr: prForCheckout(prs, { ...w, branch }),
          });
        }
      }
      if (subs.length === 0) return notSplit;
      // Even when split, keep a "+" on the project label; it starts a session
      // in the repo's main checkout (falling back to any session's cwd).
      const splitSource = instances.find((i) => !i.worktree_name) ?? instances[0];
      const splitDirectory = foreignProject ? null : splitSource?.project ?? null;
      const splitStart = section
        ? sectionStart(splitDirectory)
        : projectStart(splitDirectory, splitSource?.machine_id ?? null);
      return {
        group,
        isDraggableProject,
        split: true,
        empty: false,
        drawnElsewhere,
        machineBadges: false,
        // This row names no checkout, so its "+" always opens the new-session page.
        newSession: splitStart && { ...splitStart, workspaceFolders: [] },
        subs,
      };
    },
    [
      worktreesOn,
      groupBy,
      projectGitViews,
      removingWorktrees,
      projectsById,
      teamByProject,
      localMachineId,
      machineLabel,
      started,
    ],
  );
  type LayoutEntry = ReturnType<typeof buildEntry>;
  const renderLayout = useMemo(
    () => sidebarGroups.map((group) => buildEntry(group, null)),
    [sidebarGroups, buildEntry],
  );

  // The Machines view: Pinned stays one group at the top (a pin is about the
  // session, wherever it runs); every other session goes in its machine's
  // section, grouped inside by the usual Group by. A project with sessions on
  // two machines is under both, which is the point of the view, so its rows
  // carry no machine badges here.
  const machineSections = useMemo(() => {
    if (!machinesViewOn) return null;
    const online = new Set(
      (machineRows ?? [])
        .filter((m) => isMachineOnline(m, livenessNow))
        .map((m) => m.machine_id),
    );
    const listedProjects = groupBy === 'project' ? loadedProjects ?? [] : [];
    return sessionsByMachine(
      workspaces.filter((i) => !i.pinned_at),
      machineOrder,
      listedProjects,
    )
      .map((section) => {
        const entries = withEmptyProjectGroups(
          groupSessions(
            section.instances,
            statusFilter,
            groupBy,
            agentFilter,
            projectOrder,
            projectsById,
          ),
          listedProjects,
          workspaces,
          projectOrder,
          activeOnly,
          section.machineId,
        ).map((group) => buildEntry(group, { machineId: section.machineId }));
        return {
          machineId: section.machineId,
          offline:
            section.machineId !== null &&
            machineRows !== undefined &&
            !online.has(section.machineId),
          entries,
        };
      })
      .filter((section) =>
        section.entries.some(
          (entry) =>
            entry.empty || entry.drawnElsewhere || started.own(entry.group.instances).length > 0,
        ),
      );
  }, [
    machinesViewOn,
    machineRows,
    livenessNow,
    workspaces,
    machineOrder,
    statusFilter,
    groupBy,
    agentFilter,
    projectOrder,
    projectsById,
    loadedProjects,
    activeOnly,
    buildEntry,
    started,
  ]);

  // Dragging a machine's header moves its whole section, as a project header
  // moves its group. Only a machine in the list can be ranked, and only when
  // there is another to pass; the sessions with no machine stay last.
  const draggableMachineIds = useMemo(() => {
    if (!machineSections || !machineRows) return new Set<string>();
    const known = new Set(machineRows.map((m) => m.machine_id));
    const ids = machineSections
      .map((section) => section.machineId)
      .filter((id): id is string => id !== null && known.has(id));
    return new Set(ids.length > 1 ? ids : []);
  }, [machineSections, machineRows]);

  const handleMachineDragStart = useCallback(
    (machineId: string) => {
      draggingMachineRef.current = machineId;
      setDraggingMachine(machineId);
      applyMachineOrderDraft(machineOrderDraftRef.current ?? savedMachineOrder);
    },
    [applyMachineOrderDraft, savedMachineOrder],
  );

  // Move the dragged section to just before or after the hovered one, by
  // which half of it the pointer is over. Only the sections on screen move;
  // the merge keeps the rank of every machine with nothing to show right now.
  const handleMachineDragOver = useCallback(
    (overId: string, after: boolean) => {
      const dragging = draggingMachineRef.current;
      const draft = machineOrderDraftRef.current;
      if (dragging === null || draft === null || !machineSections) return;
      const rendered = machineSections
        .map((section) => section.machineId)
        .filter((id): id is string => id !== null && draggableMachineIds.has(id));
      const next = moveRenderedKey(rendered, dragging, overId, after);
      if (next) applyMachineOrderDraft(mergeRenderedOrder(draft, next));
    },
    [machineSections, draggableMachineIds, applyMachineOrderDraft],
  );

  // Save on drop. The shared list is reordered at once (a remount, Settings
  // and the pickers read it too), and again from the echo once the save lands,
  // in case a refetch slipped in between. A failed save says so and puts the
  // server's order back.
  const handleMachineDragEnd = useCallback(() => {
    draggingMachineRef.current = null;
    setDraggingMachine(null);
    const order = machineOrderDraftRef.current;
    const settle = () => {
      if (machineSavesInFlightRef.current === 0) applyMachineOrderDraft(null);
    };
    if (!order || !api || !machineRows) {
      settle();
      return;
    }
    const known = new Set(machineRows.map((m) => m.machine_id));
    const ranked = order.filter((id) => known.has(id));
    const unchanged =
      ranked.length === savedMachineOrder.length &&
      ranked.every((id, i) => id === savedMachineOrder[i]);
    if (unchanged) {
      settle();
      return;
    }
    machineSavesInFlightRef.current += 1;
    void mutateMachines((list) => list && rankMachines(list, ranked), { revalidate: false });
    api
      .setMachineOrder(ranked)
      .then((stored) =>
        mutateMachines((list) => list && rankMachines(list, stored.machine_ids), {
          revalidate: false,
        }),
      )
      .catch((err) => {
        console.error('Failed to save machine order:', err);
        toast.error("Couldn't save the machine order");
        void mutateMachines();
      })
      .finally(() => {
        machineSavesInFlightRef.current -= 1;
        if (draggingMachineRef.current === null) settle();
      });
  }, [api, machineRows, savedMachineOrder, mutateMachines, applyMachineOrderDraft]);

  // Collapsed machine sections, remembered (`''` for sessions with no machine).
  const [collapsedMachines, setCollapsedMachines] = useState<Set<string>>(() => {
    const saved = getPref<unknown>(MACHINE_SECTIONS_COLLAPSED_STORAGE_KEY);
    return new Set(Array.isArray(saved) ? saved.filter((k): k is string => typeof k === 'string') : []);
  });
  const toggleMachineCollapsed = useCallback((machineKey: string) => {
    setCollapsedMachines((prev) => {
      const next = new Set(prev);
      if (next.has(machineKey)) next.delete(machineKey);
      else next.add(machineKey);
      return next;
    });
  }, []);
  useEffect(() => {
    setPref(MACHINE_SECTIONS_COLLAPSED_STORAGE_KEY, [...collapsedMachines]);
  }, [collapsedMachines]);

  // Session-switching shortcuts: ⌘1–⌘9 jump to the nth session in the list
  // (display order, pinned first), ⌘] / ⌘[ move to the session below / above the
  // current one. Order must match the render exactly.
  const flatSessions = useMemo(() => {
    const flatten = (entries: LayoutEntry[]) => started.drawn(entries.flatMap(sessionsOfEntry));
    if (!machineSections) return flatten(renderLayout);
    return [
      ...flatten(renderLayout.filter((entry) => entry.group.key === 'PINNED')),
      ...machineSections.flatMap((section) => flatten(section.entries)),
    ];
  }, [renderLayout, machineSections, started]);

  const rowOrder = useMemo(() => {
    const names = (entry: LayoutEntry): string[] => [
      entry.group.key,
      ...(entry.split
        ? entry.subs.flatMap((sub) => [sub.key, ...started.drawn(sub.instances).map((i) => i.id)])
        : started.drawn(entry.group.instances).map((i) => i.id)),
      ...(teamByProject.get(entry.group.key) ?? []).map((i) => i.id),
    ];
    const ofAgents = agents.flatMap((row) => [`agent:${row.profile.id}`, ...row.sessions.map((i) => i.id)]);
    if (!machineSections) return [...ofAgents, ...renderLayout.flatMap(names)];
    return [
      ...ofAgents,
      ...renderLayout.filter((entry) => entry.group.key === 'PINNED').flatMap(names),
      ...machineSections.flatMap((section) => [section.machineId ?? '', ...section.entries.flatMap(names)]),
    ];
  }, [agents, renderLayout, machineSections, teamByProject]);
  const glides = useCalmReorder(useMemo(() => [...rowOrder].sort().join(), [rowOrder]));

  useEffect(() => {
    if (!enableKeyboardShortcuts) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const currentId = pathname?.match(/^\/dashboard\/sessions\/([^/]+)$/)?.[1] ?? null;

      // ⌘N — open the new-session page.
      if (matchesShortcut(event, 'session-new')) {
        event.preventDefault();
        go('/dashboard/sessions/new');
        return;
      }

      // Fixed ⌘1–⌘9 (Ctrl+1–9 on Windows/Linux) jump — not rebindable, it's a
      // 9-key range. Match only the OS's primary modifier so a Mac's Ctrl+digit
      // stays free for the terminal.
      const mac = isMacPlatform();
      if (
        (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        /^Digit[1-9]$/.test(event.code)
      ) {
        const target = flatSessions[Number(event.code.slice(5)) - 1];
        if (!target) return;
        event.preventDefault();
        if (target.id !== currentId) openSession(target);
        return;
      }

      const direction = matchesShortcut(event, 'session-next')
        ? 1
        : matchesShortcut(event, 'session-prev')
          ? -1
          : 0;
      if (direction === 0 || flatSessions.length === 0) return;
      const currentIndex = currentId ? flatSessions.findIndex((i) => i.id === currentId) : -1;
      const nextIndex = currentIndex === -1
        ? 0
        : Math.min(Math.max(currentIndex + direction, 0), flatSessions.length - 1);
      const target = flatSessions[nextIndex];
      event.preventDefault();
      if (target && target.id !== currentId) openSession(target);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [enableKeyboardShortcuts, flatSessions, pathname, openSession, go]);

  const handleSessionListScroll = useCallback(() => {
    if (!enableInfiniteScroll) return;
    const container = scrollContainerRef.current;
    if (!container || isLoadingMoreInstances || !hasMoreInstances) return;
    const remaining = container.scrollHeight - container.scrollTop - container.clientHeight;
    if (remaining <= 240) void loadMoreInstances();
  }, [enableInfiniteScroll, hasMoreInstances, isLoadingMoreInstances, loadMoreInstances]);

  // Auto-fill: if the loaded list is shorter than the viewport, keep loading.
  useEffect(() => {
    if (!enableInfiniteScroll || isLoading || isLoadingMoreInstances || !hasMoreInstances) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    if (container.scrollHeight <= container.clientHeight + 120) void loadMoreInstances();
  }, [
    enableInfiniteScroll,
    hasMoreInstances,
    isLoading,
    isLoadingMoreInstances,
    loadMoreInstances,
    recentInstances.length,
    // Not read above: collapsing can leave the list too short to scroll.
    collapseOverrides,
    collapsedGroups,
    collapsedMachines,
  ]);

  const renderSession = useCallback((
    instance: AgentInstanceResponse,
    opts: SessionRowOptions = {},
  ) => {
    const { machineLabel: rowMachineLabel, folderLabel, underStarter = false, underAgent = false, fold } = opts;
    const foldedRollup = fold?.folded
      ? { ...rollupOf([instance, ...fold.started], livenessNow), count: fold.started.length }
      : null;
    const isSelected =
      instance.id === selectedInstanceId ||
      (!!fold?.folded && fold.started.some((session) => session.id === selectedInstanceId));
    const isNavigating = navigatingId === instance.id;
    const done = CLOSED_STATUSES.has(instance.status);
    // `status` is self-reported and freezes at ACTIVE when an agent dies, so
    // gate the working spinner on real liveness — otherwise a dead session
    // animates as though it were busy. A just-resumed session reads live for the
    // resume grace so its stopped dot clears immediately.
    const liveState = isWithinResumeGrace(instance.id, livenessNow)
      ? 'live'
      : resolveLiveState(instance, undefined, livenessNow);
    const active = instance.status === 'ACTIVE' && isReachable(liveState);
    const stopped = !isReachable(liveState) && liveState !== 'unknown';
    // Someone else's session (shared with us): the same row, but every action
    // that manages the session — resume, pin, share, rename, archive, unread,
    // delete — is the owner's, so the menus keep only what is ours to do. Its
    // "awaiting input" is the owner's to-do too, so it gets no blue dot here.
    const foreign = !!instance.owner;
    const unread = awaitsUser(instance) && !foreign;
    const pinned = Boolean(instance.pinned_at);
    const title = getSessionTitle(instance);
    const time = formatSidebarTime(instance);
    const resumeReason = resumeBlockedReason(instance, liveState);
    const rowAgentProfile = instance.agent_profile_id && !underAgent
      ? (agentProfilesById.get(instance.agent_profile_id) ?? null)
      : null;

    // Everyone who wrote in it, once that is more than one person (§8.2). A
    // session only its owner wrote in shows no face, so a teammate's names its
    // owner on hover instead.
    const people = sessionRowPeople(instance);
    const ownerName = foreign ? instance.owner?.name?.trim() || null : null;

    const newFolder = newProjectFolder(instance, loadedProjects ?? []);
    const projectChoices = sessionProjectChoices(
      fileable,
      instance.project_id ?? null,
      (projectId) => void handleMoveToProject(instance, projectId),
      newFolder
        ? { folder: newFolder, onCreate: () => void handleMoveToNewProject(instance, newFolder) }
        : undefined,
    );

    // One config drives both the hover three-dot (SessionActionsMenu) and the
    // right-click context menu below, so the two menus can never list different
    // actions.
    const sessionActionsConfig: SessionActionsConfig = foreign
      ? {
          onCopyId: () => void copySessionId(instance.id, instance.id),
          copied: copiedSessionId === instance.id,
        }
      : {
          onResume: () => void handleResumeInstance(instance),
          showResume: !isStoredList && canResumeSession(instance, liveState),
          resumeDisabledReason:
            resumingId === instance.id
              ? 'Resuming…'
              : resumeReason
                ? resumeBlockedMessage(resumeReason)
                : null,
          resumeBlockedLabel:
            resumingId === instance.id
              ? 'Resuming…'
              : resumeReason
                ? resumeBlockedShortLabel(resumeReason)
                : null,
          onPin: () => void handleTogglePin(instance),
          isPinned: pinned,
          onShare: canShare
            ? () =>
                setShareTarget({
                  kind: 'session',
                  instanceId: instance.id,
                  title,
                  projectId: instance.project_id ?? null,
                  projectName: instance.project_id
                    ? (projectsById.get(instance.project_id)?.name ?? null)
                    : null,
                })
            : undefined,
          onRename: () =>
            setRenameDialog({ open: true, sessionId: instance.id, currentName: instance.name ?? title }),
          projectChoices,
          onCopyId: () => void copySessionId(instance.id, instance.id),
          copied: copiedSessionId === instance.id,
          onMarkDone: instance.status !== 'COMPLETED' ? () => void handleArchive(instance) : undefined,
          showMarkDone: instance.status !== 'COMPLETED',
          onStopAllWork:
            !foreign && hasWorkToStop(instance.id, recentInstances)
              ? () => void stopAllWork(instance.id)
              : undefined,
          onUnread: instance.status === 'REVIEWED' ? () => void handleUnread(instance) : undefined,
          showUnread: instance.status === 'REVIEWED',
          onDelete: () =>
            setDeleteDialog({ open: true, sessionId: instance.id, sessionName: title }),
        };
    const contextMenuActions = buildSessionActions(sessionActionsConfig);

    return (
      // Wrapper hosts the hover-actions as an absolute sibling of the Button so
      // clicking an action never propagates into the row's navigate onClick.
      // Right-click opens the session-actions context menu.
      <ContextMenu key={instance.id}>
        <ContextMenuTrigger asChild>
      <div data-flip={instance.id} className="group/session relative">
        {/* The title is the button and the row around it takes the mouse, so the
            chevron can be a button of its own. */}
        <div
          onClick={isNavigating ? undefined : () => openSession(instance)}
          title={ownerName ? `${ownerName}'s session` : undefined}
          className={cn(
            buttonVariants({ variant: 'subtle' }),
            'flex h-auto w-full justify-between gap-1 px-2 py-1.5 text-left ring-ring/50 has-[[data-row-title]:focus-visible]:ring-[1px]',
            isSelected && ITEM_SELECTED,
            done && 'opacity-50',
            isNavigating && 'pointer-events-none opacity-50',
          )}
        >
          <span className="flex min-w-0 items-center gap-1">
            <button
              type="button"
              data-row-title=""
              disabled={isNavigating}
              className="flex min-w-0 cursor-pointer items-center gap-1 text-left outline-none"
            >
              {isNavigating ? (
                <Loader2 className="h-3 w-3 shrink-0 animate-spin text-muted-foreground" />
              ) : (
                <span className="relative flex-shrink-0 flex items-center">
                  {/* A session started from a saved agent wears that agent's
                      face instead of the generic provider mark (collab P1). */}
                  {rowAgentProfile ? (
                    <PrincipalAvatar principal={agentPrincipal(rowAgentProfile)} size="xs" className="-ml-1 size-3.5 text-[11px]" />
                  ) : (
                    <AgentTypeIcon
                      agentTypeName={instance.agent_type_name ?? null}
                      whiteForOpenAI
                    />
                  )}
                  {stopped && !done && (
                    <span
                      className="absolute -right-0.5 -bottom-0.5 size-1.25 rounded-full bg-muted-foreground/50 ring-1 ring-background"
                      aria-label={liveStateLabel(liveState) ?? undefined}
                      title={liveStateHint(liveState) ?? undefined}
                    />
                  )}
                </span>
              )}
              {/* One weight for every state; awaiting-input and reviewed share
                  the same color so only the blue dot distinguishes them. */}
              <span
                className={cn(
                  'text-xs truncate font-normal',
                  done
                    ? 'text-muted-foreground/60'
                    : underStarter && !unread && !isSelected
                      ? 'text-muted-foreground'
                      : unread || instance.status === 'REVIEWED'
                        ? 'text-foreground'
                        : 'text-foreground/80',
                )}
              >
                {title}
              </span>
            </button>
            {fold && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  fold.onToggle();
                }}
                aria-expanded={!fold.folded}
                aria-label={fold.folded ? 'Show the sessions it started' : 'Hide the sessions it started'}
                title={fold.folded ? 'Show the sessions it started' : 'Hide the sessions it started'}
                className="flex shrink-0 cursor-pointer items-center self-stretch"
              >
                <ChevronRight
                  className={cn(
                    'size-3.5 text-muted-foreground/50 transition-transform group-hover/session:text-muted-foreground',
                    !fold.folded && 'rotate-90',
                  )}
                />
              </button>
            )}
          </span>
          {/* Right slot: the working spinner, else the awaiting-input blue
              dot, else the time. Reserves room for the two hover actions and
              fades out on hover so they take over the same space without
              covering the title. */}
          <span className="flex-shrink-0 pl-2 min-w-[3rem] flex items-center justify-end gap-1.5 transition-opacity group-hover/session:opacity-0">
            {folderLabel && (
              <span
                title={instance.project ?? undefined}
                className="max-w-[5rem] truncate text-[10px] text-muted-foreground/60"
              >
                {folderLabel}
              </span>
            )}
            {rowMachineLabel && (
              <MachineBadge label={rowMachineLabel} className="max-w-[5rem]" />
            )}
            <SessionRowAvatars people={people} />
            {foldedRollup ? (
              <RollupMarks rollup={foldedRollup} />
            ) : active ? (
              <span className="flex text-muted-foreground" aria-label="Working" title="Working">
                <WorkingSpinner />
              </span>
            ) : unread ? (
              <span
                className="h-2 w-2 rounded-full bg-sky-400"
                aria-label="Awaiting input"
                title="Awaiting input"
              />
            ) : (
              <span className="text-[10px] text-muted-foreground">{time}</span>
            )}
          </span>
        </div>

        {/* Hover actions: archive (or delete, once archived) + a three-dot menu
            (same actions as the right-click menu). stopPropagation/preventDefault
            keep the clicks from navigating into the session. */}
        <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5 opacity-0 transition-opacity group-hover/session:opacity-100">
          {foreign ? null : instance.status !== 'COMPLETED' ? (
            <button
              type="button"
              title="Archive"
              aria-label="Archive session"
              onClick={(e) => {
                e.stopPropagation();
                e.preventDefault();
                void handleArchive(instance);
              }}
              className="flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-foreground/[0.06] dark:hover:bg-foreground/10 hover:text-foreground"
            >
              <Archive className="h-3 w-3" />
            </button>
          ) : (
            // Already archived: there is nothing left to archive, so the same
            // slot offers the one remaining disposal. Opens the confirm dialog
            // rather than deleting on the spot.
            <button
              type="button"
              title="Delete"
              aria-label="Delete session"
              onClick={(e) => {
                e.stopPropagation();
                e.preventDefault();
                setDeleteDialog({ open: true, sessionId: instance.id, sessionName: title });
              }}
              className="flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-foreground/[0.06] dark:hover:bg-foreground/10 hover:text-foreground"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
          {/* A flex box, not a block: a block's line box is taller than the
              button and would sit it above the row's middle. */}
          <div className="flex" onClick={(e) => e.stopPropagation()}>
            <SessionActionsMenu {...sessionActionsConfig} className="h-5 w-5 p-0" />
          </div>
        </div>
      </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="font-mono">
          <SessionActionContextMenuItems actions={contextMenuActions} />
        </ContextMenuContent>
      </ContextMenu>
    );
  }, [
    selectedInstanceId,
    navigatingId,
    openSession,
    handleTogglePin,
    handleArchive,
    handleUnread,
    handleResumeInstance,
    handleMoveToProject,
    handleMoveToNewProject,
    fileable,
    loadedProjects,
    copySessionId,
    copiedSessionId,
    resumingId,
    livenessNow,
    recentInstances,
    stopAllWork,
    started,
    agentProfilesById,
  ]);

  const renderSessionTree = (instance: AgentInstanceResponse, place?: SessionRowOptions): ReactNode => {
    const below = started.under(instance);
    if (below.length === 0) return renderSession(instance, place);
    const foldKey = `started::${instance.id}`;
    const folded = isRowCollapsed(collapseOverrides, foldKey, true);
    return (
      <div key={instance.id}>
        {renderSession(instance, {
          ...place,
          fold: { started: below, folded, onToggle: () => toggleRow(foldKey, true) },
        })}
        <Collapse open={!folded}>{() => (
          // The line stands under the middle of the starter's icon.
          <div className="ml-3.5 space-y-0.5 border-l border-border pl-0.5 pt-0.5">
            {below.map((session) =>
              renderSession(session, {
                underStarter: true,
                machineLabel:
                  session.machine_id !== instance.machine_id
                    ? machineLabel(session.machine_id ?? null)
                    : null,
                folderLabel: folderApart(session, instance),
              }),
            )}
          </div>
        )}</Collapse>
      </div>
    );
  };

  // One group of the list (a project, a time bucket, a status, or Pinned) as
  // rendered. `scope` is the machine section it sits in, in the Machines view:
  // it keys the group's collapse state apart from the same project under
  // another machine, and leaves out what only makes sense once in the list
  // (dragging to reorder, the Team row).
  const renderEntry = (entry: LayoutEntry, scope: string | null): ReactNode => {
    const { key, label } = entry.group;
    const instances = started.own(entry.group.instances);
    const { isDraggableProject, split, empty, drawnElsewhere, machineBadges, newSession, subs } = entry;
    // Reordering is by project, once in the list: not inside a machine's
    // section, where a project can sit under several machines.
    const canDrag = isDraggableProject && scope === null;
    const groupKey = scope === null ? key : `${scope}::${key}`;
    // Other people's open sessions here, under the Team row. They ran on
    // their machines, so a section of one of yours has none.
    const team = scope === null ? (teamByProject.get(key) ?? []) : [];
    if (!split && !empty && !drawnElsewhere && instances.length === 0 && team.length === 0) return null;
    // A project without worktrees shown is a workspace row; a project with
    // them keeps its header, and its checkouts are the workspace rows.
    const workspaceRow = workspaceRows && isDraggableProject && !split;
    const isGroupCollapsed = label !== null && isGroupCollapsedAt(groupKey, workspaceRow);
    // What its sessions are doing, for the right end of the row while it is
    // collapsed. Only the sessions the sidebar holds count: those that pass
    // its filters and have loaded. The count is of those that run here. One
    // drawn here under its starter may run in another workspace: its state
    // shows, and it opens when it waits on you, but it is never `latest`.
    const held = isDraggableProject ? sessionsOfEntry(entry) : [];
    const opensElsewhere = workspaceRow && drawnElsewhere;
    const projectSessions = opensElsewhere ? held : started.drawn(held);
    const rollup = isDraggableProject
      ? { ...rollupOf(projectSessions, livenessNow), count: held.length }
      : null;
    const latest = workspaceRow
      ? rollupOf(opensElsewhere ? held : instances, livenessNow).latest
      : null;
    // The workspace in view has nothing left to open, so there its name
    // shows or hides its sessions, as the chevron does.
    const holdsCurrent =
      !opensElsewhere && projectSessions.some((i) => i.id === selectedInstanceId);
    const openRow = latest
      ? holdsCurrent
        ? () => toggleGroupCollapsed(groupKey, workspaceRow)
        : () => openWorkspace({ waiting: rollup?.waiting ?? null, latest })
      : null;
    // Collapsed over the session in view, the row is highlighted as that
    // session's own row would be.
    const holdsSelected = holdsCurrent && isGroupCollapsed;
    // The DB project this group maps to (only meaningful when
    // grouping by project — time/status keys aren't project ids).
    // Drives the leading icon, the Archive action, and the settings
    // link's project identity.
    const dbProject = groupBy === 'project' ? projectsById.get(key) : undefined;
    // Settings and Archive are admin+ on the project; hidden, not
    // just refused, for anyone below (the backend 403s anyway).
    const canManageProject =
      dbProject !== undefined && projectRoleAtLeast(dbProject.role, 'admin');
    const canArchiveProject = canManageProject && !dbProject.is_archived;
    // Share links need the DB project and admin standing on it
    // (an absent role reads as viewer — never as owner).
    const canShareProject =
      canShare &&
      dbProject !== undefined &&
      projectRoleAtLeast(dbProject.role, 'admin');
    const importMachines =
      dbProject && !dbProject.is_archived
        ? (ownMachines ?? []).filter(
            (m) =>
              canImportFrom(m) &&
              dbProject.directories.some((d) => d.machine_id === m.machine_id),
          )
        : [];
    const canImportSessions = importMachines.length > 0;
    // "Project settings" opens the per-project pane in Settings,
    // routed by the DB project id (the pane resolves folders and
    // worktree config from the project's own directory rows).
    const projectSettingsHref =
      dbProject && canManageProject ? settingsHrefForProject(dbProject.id) : null;
    // A project someone shared with us that we follow into this list:
    // it can be taken out again, left, and — with the tasks
    // scope — its board opened, like under "Shared with me".
    const followedShared =
      dbProject !== undefined && isFollowedSharedProject(dbProject) ? dbProject : null;
    const sharedBoard = followedShared?.scopes?.includes('tasks') ?? false;
    // A followed shared project's automations, beside its task
    // board, like under "Shared with me". Your own project's menu
    // manages the project instead; its tasks and automations are
    // each a page with a project picker.
    const projectAutomationsHref =
      followedShared && (followedShared.scopes ?? []).includes('automations')
        ? `/dashboard/automation?project=${encodeURIComponent(followedShared.id)}`
        : null;
    const groupChevron = (
      <ChevronRight
        className={cn(
          'h-3 w-3 shrink-0 text-muted-foreground/50 transition-transform group-hover/label:text-muted-foreground',
          !isGroupCollapsed && 'rotate-90',
        )}
      />
    );
    const projectHeader = label ? (
      // Wrapper carries the drag handle and hover group so the
      // collapse toggle, actions menu, and "+" can be sibling buttons
      // (a button cannot nest inside a button).
      <div
        data-flip={`head:${groupKey}`}
        draggable={canDrag}
        onDragStart={
          canDrag
            ? (event) => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', key);
                handleProjectDragStart(key);
              }
            : undefined
        }
        onDragEnd={canDrag ? handleProjectDragEnd : undefined}
        className={cn(
          'group/label flex w-full items-center gap-1 pl-3 pr-2 py-1 mt-2 first:mt-0',
          canDrag && 'cursor-grab active:cursor-grabbing',
          rollup && 'relative',
          holdsSelected && cn('rounded-md', ITEM_SELECTED),
        )}
      >
        <button
          type="button"
          onClick={
            empty && newSession
              ? () => startSession(newSession)
              : (openRow ?? (() => toggleGroupCollapsed(groupKey, workspaceRow)))
          }
          aria-expanded={empty || openRow ? undefined : !isGroupCollapsed}
          className={cn(
            'flex min-w-0 cursor-pointer items-center gap-2 text-left',
            // A workspace row's chevron is its own button, right after the name.
            !(openRow && !empty) && 'flex-1',
          )}
        >
          {/* Project groups show the DB project's image/emoji, or a
              folder that opens with the group; time/status groups
              have no project identity, so no icon (§5a). */}
          {groupBy === 'project' &&
            (dbProject?.owner ? (
              <ProjectIconWithOwner
                project={dbProject}
                owner={dbProject.owner}
                open={!isGroupCollapsed && !empty && !opensElsewhere}
              />
            ) : (
              <ProjectIcon
                project={dbProject ?? { id: key, name: label }}
                open={!isGroupCollapsed && !empty && !opensElsewhere}
                className="size-4"
              />
            ))}
          <span className="truncate text-[0.8rem] font-normal text-muted-foreground">
            {label}
          </span>
          {!empty && !openRow && groupChevron}
        </button>
        {!empty && openRow && (
          <>
            {!opensElsewhere && (
              <button
                type="button"
                onClick={() => toggleGroupCollapsed(groupKey, workspaceRow)}
                aria-expanded={!isGroupCollapsed}
                aria-label={isGroupCollapsed ? `Expand ${label}` : `Collapse ${label}`}
                className="flex shrink-0 cursor-pointer items-center self-stretch"
              >
                {groupChevron}
              </button>
            )}
            {/* The rest of the row opens it too; the name is the keyboard's way. */}
            <span aria-hidden onClick={openRow} className="flex-1 cursor-pointer self-stretch" />
          </>
        )}
        {(isGroupCollapsed || opensElsewhere) && rollup && <WorkspaceRollupMark rollup={rollup} />}
        {(projectSettingsHref ||
          canArchiveProject ||
          canShareProject ||
          canImportSessions ||
          followedShared) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                title="Project actions"
                aria-label="Project actions"
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-muted-foreground/20 hover:text-foreground group-hover/label:opacity-100 focus:opacity-100"
              >
                <MoreHorizontal className="h-3 w-3" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="font-mono">
              {projectSettingsHref && (
                <DropdownMenuItem
                  className="cursor-pointer gap-2 text-xs"
                  onSelect={() => go(projectSettingsHref)}
                >
                  <Settings className="h-3.5 w-3.5" />
                  Project settings
                </DropdownMenuItem>
              )}
              {canShareProject && dbProject && (
                <DropdownMenuItem
                  className="cursor-pointer gap-2 text-xs"
                  onSelect={() =>
                    setShareTarget({
                      kind: 'project',
                      projectId: dbProject.id,
                      name: dbProject.name,
                      initialScope: 'sessions',
                    })
                  }
                >
                  <Share className="h-3.5 w-3.5" />
                  Share project…
                </DropdownMenuItem>
              )}
              {canImportSessions && dbProject && (
                <DropdownMenuItem
                  className="cursor-pointer gap-2 text-xs"
                  onSelect={() => setImportTarget({ project: dbProject, machines: importMachines })}
                >
                  <Download className="h-3.5 w-3.5" />
                  Import sessions
                </DropdownMenuItem>
              )}
              {canArchiveProject && dbProject && (
                <DropdownMenuItem
                  className="cursor-pointer gap-2 text-xs"
                  onSelect={() => void handleArchiveProject(dbProject.id)}
                >
                  <Archive className="h-3.5 w-3.5" />
                  Archive project
                </DropdownMenuItem>
              )}
              {followedShared && sharedBoard && (
                <DropdownMenuItem
                  className="cursor-pointer gap-2 text-xs"
                  onSelect={() =>
                    go(`/dashboard/tasks?project=${encodeURIComponent(followedShared.id)}`)
                  }
                >
                  <ListTodo className="h-3.5 w-3.5" />
                  Tasks
                </DropdownMenuItem>
              )}
              {projectAutomationsHref && (
                <DropdownMenuItem
                  className="cursor-pointer gap-2 text-xs"
                  onSelect={() => go(projectAutomationsHref)}
                >
                  <AutomationIcon className="h-3.5 w-3.5" />
                  Automations
                </DropdownMenuItem>
              )}
              {followedShared && (
                <DropdownMenuItem
                  className="cursor-pointer gap-2 text-xs"
                  onSelect={() => void handleSetFollowed(followedShared, false)}
                >
                  <PanelLeftClose className="h-3.5 w-3.5" />
                  Remove from sidebar
                </DropdownMenuItem>
              )}
              {followedShared && (
                <DropdownMenuItem
                  className="cursor-pointer gap-2 text-xs"
                  onSelect={() => setLeavingProject(followedShared)}
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Leave project
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {newSession && <NewSessionButton label={label} onClick={() => startSession(newSession)} />}
      </div>
    ) : null;
    return (
      <div
        key={groupKey}
        className={cn('mb-1', draggingProject === key && 'opacity-50')}
        onDragOver={
          canDrag && draggingProject !== null
            ? (event) => {
                event.preventDefault();
                const rect = event.currentTarget.getBoundingClientRect();
                handleProjectDragOver(key, event.clientY > rect.top + rect.height / 2);
              }
            : undefined
        }
        onDrop={
          canDrag && draggingProject !== null
            ? (event) => event.preventDefault()
            : undefined
        }
      >
        {projectHeader &&
          (projectSettingsHref ? (
            <ContextMenu>
              <ContextMenuTrigger asChild>{projectHeader}</ContextMenuTrigger>
              <ContextMenuContent className="font-mono">
                <ContextMenuItem
                  className="cursor-pointer gap-2 text-xs"
                  onSelect={() => go(projectSettingsHref)}
                >
                  <Settings className="h-3.5 w-3.5" />
                  Project settings
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          ) : (
            projectHeader
          ))}
        <Collapse open={!isGroupCollapsed}>{() => (
          // Indent sessions a step in from their group header so they
          // read as children, not siblings — matching the worktree
          // split's pl-3.5, whether or not worktree display is on.
          <div className={cn('space-y-0.5', !split && 'pl-3.5')}>
            {!split
              ? instances.map((instance) =>
                  renderSessionTree(
                    instance,
                    machineBadges
                      ? { machineLabel: machineLabel(instance.machine_id ?? null) }
                      : undefined,
                  ),
                )
              : subs.map((rsub) => {
                  const subKey = scope === null ? rsub.key : `${scope}::${rsub.key}`;
                  const isSubCollapsed = isGroupCollapsedAt(subKey, workspaceRows);
                  const subInstances = started.own(rsub.instances);
                  const elsewhere = subInstances.length === 0 && rsub.instances.length > 0;
                  const subDrawn = elsewhere ? rsub.instances : started.drawn(rsub.instances);
                  const subRollup = workspaceRows
                    ? { ...rollupOf(subDrawn, livenessNow), count: rsub.instances.length }
                    : null;
                  const subLatest = workspaceRows
                    ? rollupOf(elsewhere ? rsub.instances : subInstances, livenessNow).latest
                    : null;
                  const subCurrent =
                    workspaceRows && !elsewhere && subDrawn.some((i) => i.id === selectedInstanceId);
                  const toggleSub = () => toggleGroupCollapsed(subKey, workspaceRows);
                  const { remove, newSession: start } = rsub;
                  return (
                    <div key={rsub.key}>
                      <div data-flip={`head:${subKey}`}>
                        <WorktreeSubGroupHeader
                          label={rsub.label}
                          checkoutRef={rsub.checkoutRef}
                          collapsed={isSubCollapsed}
                          onToggleCollapsed={toggleSub}
                          // In the workspace in view, the name shows or hides
                          // its sessions instead: there is nothing to open.
                          onOpen={
                            subLatest
                              ? subCurrent
                                ? toggleSub
                                : () => openWorkspace({ waiting: subRollup?.waiting ?? null, latest: subLatest })
                              : undefined
                          }
                          rollup={subRollup}
                          drawnElsewhere={elsewhere}
                          current={subCurrent}
                          onNewSession={start && (() => startSession(start))}
                          folder={rsub.folder}
                          machineLabel={rsub.machineLabel}
                          worktreeBranch={rsub.worktreeBranch}
                          empty={rsub.instances.length === 0}
                          missing={rsub.missing}
                          pr={rsub.pr}
                          onRequestDelete={
                            remove
                              ? () =>
                                  void requestWorktreeDelete({ ...remove, missing: rsub.missing })
                              : undefined
                          }
                        />
                      </div>
                      <Collapse open={!isSubCollapsed && subInstances.length > 0}>{() => (
                        <div className="space-y-0.5 pl-3.5">
                          {subInstances.map((instance) => renderSessionTree(instance))}
                        </div>
                      )}</Collapse>
                    </div>
                  );
                })}
          </div>
        )}</Collapse>
        {/* Other people's sessions in this project, after your own
            and apart from them — a sibling of the branch rows. */}
        <Collapse open={!isGroupCollapsed && team.length > 0}>{() => (
          <TeamSubGroup
            label={teamRowLabel(team, dbProject)}
            sessions={team}
            expanded={expandedTeams.has(key)}
            onToggle={() => toggleTeamExpanded(key)}
            working={team.some(
              (i) =>
                i.status === 'ACTIVE' &&
                isReachable(resolveLiveState(i, undefined, livenessNow)),
            )}
            renderSession={(instance) => renderSession(instance)}
          />
        )}</Collapse>
      </div>
    );
  };

  return (
    <>
      <div className="flex-1 flex flex-col min-h-0">
        <div
          ref={scrollContainerRef}
          className="flex-1 overflow-y-auto pl-2 pr-0.5 custom-scrollbar"
          onScroll={enableInfiniteScroll ? handleSessionListScroll : undefined}
        >
          <SidebarAgents
            rows={agents}
            loadingSessions={isLoadingFirst}
            selectedSessionId={selectedInstanceId}
            selectedAgentId={chatAgentId}
            now={livenessNow}
            isCollapsed={(key, byDefault) => isRowCollapsed(collapseOverrides, key, byDefault)}
            onToggle={toggleRow}
            onOpen={openAgent}
            onNewChat={startAgentChat}
            onShowSettings={(profile) => go(agentSettingsPath(profile))}
            onDelete={setDeletingAgent}
            onNewAgent={() => setCreatingAgent(true)}
            renderSession={(session) =>
              renderSession(session, {
                underStarter: true,
                underAgent: true,
                folderLabel: placeUnderAgent(session, projectsById),
              })
            }
          />
          <div className="sticky top-0 z-10 flex items-center justify-between bg-surface-nav py-1 pl-3 pr-1">
            <span className="text-xs font-light text-muted-foreground/70">
              Workspaces
            </span>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                title="Kanban"
                aria-label="Kanban"
                onClick={() => go('/dashboard/kanban')}
                className={cn(
                  'flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-foreground/[0.06] dark:hover:bg-foreground/10 hover:text-foreground',
                  pathname === '/dashboard/kanban' && ITEM_SELECTED,
                )}
              >
                <Kanban className="h-3.5 w-3.5" />
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    title="View options"
                    aria-label="View options"
                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-foreground/[0.06] dark:hover:bg-foreground/10 hover:text-foreground"
                  >
                    <ListFilter className="h-3.5 w-3.5" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="w-48 border-menu-border bg-menu-elevated font-mono text-[11px]"
                >
                  <FilterSubRow
                    label="Group by"
                    value={GROUP_BY_OPTIONS.find((o) => o.value === groupBy)?.label ?? 'Project'}
                  >
                    {GROUP_BY_OPTIONS.map(({ value, label }) => (
                      <FilterOptionItem
                        key={value}
                        label={label}
                        selected={groupBy === value}
                        onSelect={() => handleSetGroupBy(value)}
                      />
                    ))}
                  </FilterSubRow>
                  {/* Worktree is a sub-dimension of project, so it only appears
                      where it does anything; Machines is always offered. */}
                  <FilterSubRow label="Display">
                    {enableWorktrees && groupBy === 'project' && (
                      <FilterOptionItem
                        label="Worktrees"
                        selected={displayWorktrees}
                        onSelect={() => handleSetDisplayWorktrees(!displayWorktrees)}
                        keepOpen
                      />
                    )}
                    <FilterOptionItem
                      label="Machines"
                      selected={displayMachines}
                      onSelect={() => handleSetDisplayMachines(!displayMachines)}
                      keepOpen
                    />
                  </FilterSubRow>
                  <DropdownMenuSeparator />
                  <FilterSubRow
                    label="Status"
                    value={STATUS_FILTER_OPTIONS.find((o) => o.value === statusFilter)?.label ?? 'All'}
                  >
                    {STATUS_FILTER_OPTIONS.map(({ value, label }) => (
                      <FilterOptionItem
                        key={value}
                        label={label}
                        selected={statusFilter === value}
                        onSelect={() => handleSetStatusFilter(value)}
                      />
                    ))}
                  </FilterSubRow>
                  <FilterSubRow label="Agent" value={agentFilter === 'all' ? 'All' : agentFilter}>
                    <FilterOptionItem
                      label="All"
                      selected={agentFilter === 'all'}
                      onSelect={() => handleSetAgentFilter('all')}
                    />
                    {agentNames.map((name) => (
                      <FilterOptionItem
                        key={name}
                        label={name}
                        selected={agentFilter === name}
                        onSelect={() => handleSetAgentFilter(name)}
                      />
                    ))}
                  </FilterSubRow>
                </DropdownMenuContent>
              </DropdownMenu>
              <button
                type="button"
                title="New session"
                aria-label="New session"
                onClick={() => go('/dashboard/sessions/new')}
                className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-foreground/[0.06] dark:hover:bg-foreground/10 hover:text-foreground"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          {isLoadingFirst ? (
            <div className="pl-3 pr-2 py-4 space-y-3 animate-pulse">
              {Array.from({ length: 5 }).map((_, index) => (
                <div key={`session-skeleton-${index}`} className="rounded-md bg-muted/20 p-2">
                  <div className="space-y-2">
                    <div className="h-3 w-9/10 rounded-full bg-muted-foreground/15" />
                    <div className="h-3 w-6/10 rounded-full bg-muted-foreground/10" />
                  </div>
                </div>
              ))}
            </div>
          ) : workspaces.length === 0 &&
            teamByProject.size === 0 &&
            !renderLayout.some((entry) => entry.empty) ? (
            <div className="flex flex-col items-center px-4 pt-10 pb-4 text-center">
              <MessageCircleMore className="h-8 w-8 text-muted-foreground" strokeWidth={1.5} />
              <p className="mt-3 text-xs font-medium text-foreground">No sessions yet</p>
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                Sessions you start will show up here.
              </p>
            </div>
          ) : (
            <FlipList
              listRef={scrollContainerRef}
              order={rowOrder.join()}
              most={MAX_GLIDING_ROWS}
              when={() => glides() && draggingProject === null && draggingMachine === null}
            >
              <div className={cn('space-y-1 pb-2', revealClass)}>
                {!machineSections
                  ? renderLayout.map((entry) => renderEntry(entry, null))
                  : [
                      ...renderLayout
                        .filter((entry) => entry.group.key === 'PINNED')
                        .map((entry) => renderEntry(entry, null)),
                      ...machineSections.map((section) => {
                        const { machineId } = section;
                        const machineKey = machineId ?? '';
                        const collapsed = collapsedMachines.has(machineKey);
                        const canDragMachine =
                          machineId !== null && draggableMachineIds.has(machineId);
                        const dropTarget = canDragMachine && draggingMachine !== null;
                        return (
                          <div
                            key={`machine::${machineKey}`}
                            className={cn(
                              'mt-2 first:mt-0',
                              draggingMachine !== null &&
                                draggingMachine === machineId &&
                                'opacity-50',
                            )}
                            onDragOver={
                              dropTarget
                                ? (event) => {
                                    event.preventDefault();
                                    const rect = event.currentTarget.getBoundingClientRect();
                                    handleMachineDragOver(
                                      machineId,
                                      event.clientY > rect.top + rect.height / 2,
                                    );
                                  }
                                : undefined
                            }
                            onDrop={dropTarget ? (event) => event.preventDefault() : undefined}
                          >
                            <div data-flip={`machine:${machineKey}`}>
                              <MachineSectionHeader
                                label={machineLabel(machineId) ?? '…'}
                                offline={section.offline}
                                collapsed={collapsed}
                                onToggle={() => toggleMachineCollapsed(machineKey)}
                                onDragStart={
                                  canDragMachine ? () => handleMachineDragStart(machineId) : undefined
                                }
                                onDragEnd={canDragMachine ? handleMachineDragEnd : undefined}
                              />
                            </div>
                            {/* The rows sit where they do without the view:
                                the band above marks the machine, so they need
                                no indent or guide line of their own. */}
                            <Collapse open={!collapsed}>{() => (
                              <div className="mt-1 space-y-1">
                                {section.entries.map((entry) => renderEntry(entry, `m:${machineKey}`))}
                              </div>
                            )}</Collapse>
                          </div>
                        );
                      }),
                    ]}
                {enableInfiniteScroll && isLoadingMoreInstances ? (
                  <div className="flex items-center justify-center py-3 text-muted-foreground">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  </div>
                ) : null}
              </div>
            </FlipList>
          )}
          {/* Other people's work shared with you (P5). Cloud only: the
              logged-out desktop has no account for anyone to share with. */}
          {canShare && (
            <div data-flip="shared">
              <SidebarSharedWithMe
                api={api}
                instances={shared.instances}
                projectsById={projectsById}
                statusFilter={statusFilter}
                agentFilter={agentFilter}
                now={livenessNow}
                onProjectsChanged={() => {
                  refreshProjects();
                  refreshShared();
                }}
                onSetFollowed={(project, followed) => void handleSetFollowed(project, followed)}
              />
            </div>
          )}
        </div>
      </div>

      {/* Context-menu confirmations (shared dialogs). */}
      <RenameSessionDialog
        open={renameDialog.open}
        onOpenChange={(open) => setRenameDialog((prev) => ({ ...prev, open }))}
        sessionId={renameDialog.sessionId}
        currentName={renameDialog.currentName}
        onRename={(id, name) => void renameSession(id, name)}
      />
      {archiveDialog}

      <DeleteSessionDialog
        open={deleteDialog.open}
        onOpenChange={(open) => setDeleteDialog((prev) => ({ ...prev, open }))}
        sessionId={deleteDialog.sessionId}
        sessionName={deleteDialog.sessionName}
        onDelete={(id) => void handleDelete(id)}
      />
      <NewAgentDialog
        open={creatingAgent}
        onOpenChange={setCreatingAgent}
        onCreated={(profile) => go(agentChatPath(profile))}
      />
      <DeleteAgentDialog
        profile={deletingAgent}
        onClose={() => setDeletingAgent(null)}
        onConfirm={confirmDeleteAgent}
      />
      <ShareLinkDialog
        open={shareTarget !== null}
        onOpenChange={(open) => {
          if (!open) setShareTarget(null);
        }}
        target={shareTarget}
      />
      {importTarget && (
        <ImportProjectSessionsDialog {...importTarget} onClose={() => setImportTarget(null)} />
      )}
      <LeaveProjectDialog
        api={api}
        project={leavingProject}
        onClose={() => setLeavingProject(null)}
        onLeft={() => {
          refreshProjects();
          refreshShared();
        }}
      />
      {enableWorktrees && (
        <WorktreeDeleteDialog
          open={worktreeDelete !== null}
          onOpenChange={(open) => {
            if (!open) setWorktreeDelete(null);
          }}
          checkoutRef={worktreeDelete?.checkoutRef ?? null}
          hasSession={worktreeDelete?.hasSession ?? false}
          isDirty={worktreeDelete?.isDirty ?? false}
          error={worktreeDelete?.error ?? null}
          onConfirm={() => void confirmWorktreeDelete()}
        />
      )}
    </>
  );
}
