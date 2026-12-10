'use client';

import { useState, useEffect, useCallback, useRef, useMemo, Suspense } from 'react';
import useSWR from 'swr';
import { preload } from 'react-dom';
import { useRouter, useSearchParams } from 'next/navigation';
import Image from 'next/image';
import posthog from 'posthog-js';
import { getWsClient, RpcError, type MachineBody } from '@/lib/ws-client';
import { mergeMachineUpdate } from '@/lib/machine-update';
import { useMachineStream } from '@/lib/hooks/use-ws-stream';
import { Button } from '@/components/ui/button';
import {
  RefreshCw,
  Loader2,
  Circle,
  ArrowUp,
  Check,
  Folder,
  ListTodo,
  Monitor,
  X,
} from 'lucide-react';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import type { AgentProfile, MachineSummary, ProjectResponse, ReferenceCandidate, TaskResponse, TeamSummary } from '@/lib/backend-api';
import {
  activeReferences,
  addReference,
  candidateToComposerReference,
  composeOutgoingMessage,
  referencedTaskIds,
  toComposerReference,
  type ComposerReference,
} from '@/lib/composer-references';
import { TEAMS_KEY } from '@/lib/use-team-invitations';
import { useProjects } from '@/lib/use-projects';
import { TaskPickerPopover } from '@/components/dashboard/task-picker-popover';
import { MentionTextarea } from '@/components/mention-textarea';
import { AgentTypeIcon, getAgentLogoSrc } from '@/components/dashboard/agent-type-icon';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import { SavedAgentItems } from '@/components/dashboard/saved-agent-items';
import { agentPrincipal, agentProfileBlockedReason } from '@/lib/use-agent-profiles';
import { ChipDropdown, ModeIcon, ModelListItems, PERMISSION_LIST_WIDTH_CLASS, TickItem, modelListWidthClass } from '@/components/dashboard/session-config-dropdown';
import { rpcGitStatus, rpcGitWorktreeListWithMain, type WorktreeListing } from '@/components/files-git-panel/rpc';
import { SidePanelButton } from '@/components/workspace/layout-view';
import { NewSessionPanel, useNewSessionPanel } from '@/components/workspace/new-session-panel';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  readSpawnFailure,
  resetNewSessionGuards,
  trackNewSessionViewed,
  trackSessionCreateFailed,
  trackSubmitBlocked,
  type MachineState,
  type SessionCreateFailure,
  type SubmitBlockedReason,
} from '@/lib/desktop-telemetry';
import { toAbsolutePath } from '@/lib/utils';
import {
  isMachineOnline as isMachineOnlineShared,
  sortMachinesOnlineFirst as sortMachinesOnlineFirstShared,
} from '@/lib/session-liveness';
import {
  AGENT_CATALOG_FALLBACK,
  agentById,
  agentPickerLabel,
  customAgentLabel,
  catalogWithCachedModels,
  effortChoices,
  effortField,
  familyEffortChoices,
  loadPersistedSelection,
  pickerModels,
  reconcileAgainst,
  savePersistedSelection,
  toSpawnMetadata,
  type AgentCatalog,
  type CatalogEnumEntry,
  type CatalogModel,
  type SessionConfig,
} from '@/lib/agent-catalog';
import type { MachineAgentModelsCache } from '@/lib/backend-api';
import { machineSupportsAgentScan, readAvailableAgents, rpcScanAgents } from '@/lib/desktop-agent-scan';
import { installOsForPlatform } from '@/lib/desktop-agent-install';
import { agentAvailability, firstInstalledAgent, providerSetupHref, splitByInstalled } from '@/lib/agent-availability';
import { InstallAgentPanel } from './install-agent-panel';
import {
  machineSupportsAgentModelsRefresh,
  machineSupportsProviderConfig,
  readAgentLabels,
  rpcProviderProbe,
  rpcRefreshAgentModels,
} from '@/lib/desktop-provider-config';
import { DirectoryPickerPopover } from '@/components/dashboard/directory-picker-popover';
import {
  SetProjectLocationDialog,
  type SetProjectLocationTarget,
} from '@/components/dashboard/set-project-location-dialog';
import { AddToChatMenu } from '@/components/dashboard/add-to-chat-menu';
import { ChatUsageIndicator } from '@/components/chat-usage-indicator';
import {
  fetchProviderUsageWindows,
  machineSupportsProviderUsage,
  providerHasUsageFetcher,
} from '@/lib/provider-usage';
import { SlashCommandSuggestions } from '@/components/dashboard/slash-command-suggestions';
import { useSlashCommands } from '@/lib/hooks/use-slash-commands';
import type { SlashCommand, AgentType } from '@/lib/constants/slash-commands';
import { applySlashCommandSelection, commandInsertText, detectSlashCommand, slashCommandMatches } from '@/lib/slash-command-utils';
import { WorktreePickerPopover } from '@/components/dashboard/worktree-picker-popover';
import {
  machineSupportsWorktree,
  machineSupportsWorktreeName,
  resolveWorktreeSpawn,
  type WorktreeMode,
} from '@/lib/worktree-selection';
import {
  canLinkMyFolder,
  canonicalPath,
  directoryChipLabel,
  joinSubpath,
  pickProjectMachine,
  projectsNotOnMachine,
  projectsOnMachine,
  relativeSubpath,
  resolveProjectForDirectory,
  type ProjectMachineChoice,
} from '@/lib/project-paths';
import { useLocalMachineId } from '@/lib/use-is-local-machine';
import { ProjectIcon } from '@/components/dashboard/task-ui';
import { loadPromptDraft, savePromptDraft, clearPromptDraft } from '@/lib/new-session-draft';
import { clearForkContext, loadForkContext, type ForkContext } from '@/lib/fork-session';
import { currentPathname, openCreatedSession, shouldOpenCreatedSession } from '@/lib/new-session-navigation';
import { getSessionPrewarmer, machineSupportsPrewarm, shouldPrewarm } from '@/lib/session-prewarm';
import { getDesktopConfig } from '@/lib/runtime-config';
import { DRAG_REGION, NO_DRAG } from '@/lib/app-region';
import { DesktopCollapsedLead, DesktopWindowControlsSpacer } from '@/components/desktop/window-chrome';
import { comboInline, getShortcutCombo, matchesShortcut } from '@/lib/desktop-shortcuts';
import { getDesktopShellBridge } from '@/lib/desktop-shell';
import { collectComposerDrop, folderPathToMention } from '@/lib/chat-drop';
import { collectComposerPaste, pasteTargetIsEditable } from '@/lib/chat-paste';
import { FolderRefChip } from '@/components/folder-ref-chip';
import { ForkContextChip } from '@/components/dashboard/fork-context-chip';
import { AnnotationsChip } from '@/components/dashboard/annotations-chip';
import {
  appendAnnotations,
  clearAnnotationHandoff,
  loadAnnotationHandoff,
  saveAnnotationHandoff,
  type ChatAnnotation,
} from '@/lib/chat-annotations';
import { postInstanceMessage } from '@/lib/agent-instance-api';
import { toast, type ToastOptions } from '@/lib/toast';
import { MAX_ATTACHMENTS_PER_MESSAGE, MAX_ATTACHMENT_BYTES, type ChatUploadedAttachment } from '@/components/chat-input';
import { formatFileSize } from '@/components/chat-attachments';
import { ChevronRight, GitBranch, File as FileIcon, FolderPlus } from 'lucide-react';

const MACHINE_REFRESH_INTERVAL_MS = 30_000;

const EMPTY_AGENT_MODELS_CACHE: MachineAgentModelsCache = { models: {}, modes: {} };
// Agents a daemon lists without a session (`refresh-agent-models`); the rest
// (the ACP agents) need the auto-probe below to show their own lists.
const LISTED_WITHOUT_A_SESSION = new Set(['claude', 'codex', 'pi', 'omp', 'antigravity', 'opencode']);

/** One attachment picked before the session exists: preview now, upload later.
 *
 * Unlike the chat input's `PendingUpload` there is no `uploading` / `meta`
 * state, because nothing can be uploaded at pick time — `POST /api/attachments`
 * requires an `agent_instance_id`, and on this page no instance exists until
 * `spawn-session` returns. See `handleSubmit` for the deferred-upload order. */
interface PendingImage {
  key: string;
  previewUrl: string;
  file: File;
  isImage: boolean;
}

/**
 * Tell the chat page whether a first message is on its way, so it shows the
 * "Starting your session" loader instead of the idle "Session ready" state
 * (web's equivalent of mobile's hasInitialPrompt nav arg).
 */
function markSessionHasPrompt(instanceId: string, hasPrompt: boolean) {
  try {
    if (instanceId) {
      sessionStorage.setItem(`vicoa.session.${instanceId}.hasPrompt`, hasPrompt ? '1' : '0');
    }
  } catch { /* sessionStorage unavailable — chat page falls back to idle */ }
}

/**
 * Hand a new worktree's setup commands the daemon did NOT run (from the
 * spawn-session result) to the session view. Same one-app-run sessionStorage
 * hand-off as markSessionHasPrompt; the session's workspace reads and clears it once,
 * so setup never re-runs on a later visit. The daemon runs a trusted repo's
 * setup itself and returns no commands — the header's WorktreeSetupBadge shows
 * that run's progress instead.
 *
 * `trusted` is the daemon's verdict on the committed vicoa.json (false for a repo
 * the user hasn't approved on this machine → the panel confirms before running);
 * `sourceRepo` is the checkout the commands came from, needed to grant trust.
 */
function markSessionSetupCommands(
  instanceId: string,
  payload: {
    commands: string[];
    /** The repo's teardown, sent with an untrusted setup so the confirm can show
     * it (approving lets it run unattended on removal). `null` = an older
     * daemon that doesn't send it. */
    teardownCommands: string[] | null;
    trusted: boolean;
    sourceRepo: string;
    env: Record<string, string>;
    /** The daemon is the executor (it returned `worktree_setup`): a trusted repo
     * is already running there and a confirmed untrusted one is handed back to
     * it over `worktree-run-setup`. Absent → an old daemon that never runs setup
     * itself, so the session view types the commands into its terminal. */
    daemonRuns: boolean;
    worktreePath: string;
  },
) {
  try {
    if (instanceId && payload.commands.length > 0) {
      sessionStorage.setItem(
        `vicoa.session.${instanceId}.setupCommands`,
        JSON.stringify(payload),
      );
    }
  } catch { /* sessionStorage unavailable — setup just won't auto-run */ }
}

/** Upload one picked image against a now-existing instance. Resolves to the
 * attachment id, or null when the upload failed — the caller sends whatever
 * made it through rather than failing the (already created) session. */
async function uploadImageAttachment(instanceId: string, file: File): Promise<string | null> {
  try {
    const formData = new FormData();
    formData.append('agent_instance_id', instanceId);
    formData.append('file', file);
    const response = await fetch('/api/attachments', { method: 'POST', body: formData });
    if (!response.ok) throw new Error(`upload failed (${response.status})`);
    const meta = (await response.json()) as ChatUploadedAttachment;
    return meta.id;
  } catch (error) {
    console.error('Attachment upload failed:', error);
    return null;
  }
}

/**
 * What to say when the composer can't submit, per surface.
 *
 * Split by surface because the original copy was web-only: "Run `vicoa daemon`
 * to connect this machine" is unactionable in the desktop app, where the daemon
 * is bundled and supervised by Electron. The user has no such command and
 * should never need one.
 */
const SUBMIT_BLOCKED_COPY: Record<SubmitBlockedReason, { web: string; desktop: string }> = {
  // Never shown as a banner: the not-installed notice and install panel say it
  // with the actions attached. Here so the record stays complete.
  agent_not_installed: {
    web: 'The selected agent is not installed on this machine.',
    desktop: 'The selected agent is not installed on this machine.',
  },
  no_api: {
    web: 'Unable to reach the API. Check that you are still signed in.',
    desktop: 'Unable to reach the API. Check that you are still signed in.',
  },
  no_machine: {
    web: 'No machines connected. Run `vicoa daemon` on a machine to connect it.',
    desktop: 'Waiting for this machine to connect. The Vicoa daemon is still starting up.',
  },
  machine_offline: {
    web: 'This machine is offline. Sessions can only be started on online machines.',
    desktop: 'This machine is offline because the Vicoa daemon stopped. Restarting Vicoa reconnects it.',
  },
  no_directory: {
    web: 'Choose a folder to work in before starting a session.',
    desktop: 'Choose a folder to work in before starting a session.',
  },
};

/** Setup chips above the prompt box (machine · directory · worktree).
    Same surface as the prompt box; hover ≈ the dropdown-item highlight
    composited over it. */
const SETUP_CHIP_CLASS =
  'flex h-7 min-w-0 items-center gap-1.5 rounded-lg bg-background dark:bg-menu px-2.5 text-xs font-mono text-foreground/90 transition-colors hover:bg-menu-elevated disabled:cursor-not-allowed disabled:opacity-50';

/**
 * Compose the initial prompt seeded from a task (plan §6): the task title +
 * body on top, the chosen sub-tasks as a numbered checklist below, then any
 * extra text the user typed. Empty sections are omitted, so a task with no
 * body/sub-tasks/extra simply yields its title.
 */
function composeTaskPrompt(
  task: TaskResponse,
  subtasks: TaskResponse[],
  extra: string,
): string {
  const parts: string[] = [task.title];
  const body = task.description?.trim();
  if (body) parts.push(body);
  if (subtasks.length > 0) {
    const lines = subtasks.map((sub, i) => {
      const subBody = sub.description?.trim();
      return subBody ? `${i + 1}. ${sub.title}\n${subBody}` : `${i + 1}. ${sub.title}`;
    });
    parts.push(`Subtasks:\n${lines.join('\n\n')}`);
  }
  if (extra) parts.push(extra);
  return parts.join('\n\n').trim();
}

/** A worktree to preselect once `directory` lands on the project's folder
 * — from the sidebar's per-worktree "+" or from normalising a typed worktree
 * path back to its repo. */
interface PendingWorktreePreselect {
  /** The `directory` value the preselect belongs to (the project's folder). */
  directory: string;
  path: string;
  branch: string;
}

function readWorktreePreselect(params: URLSearchParams): PendingWorktreePreselect | null {
  const directory = params.get('directory');
  const branch = params.get('worktreeBranch');
  if (!directory || !branch) return null;
  // Older links carried the worktree itself as `directory`; keep them working
  // — the normalisation effect moves the chip onto the project once the daemon
  // reports the repo's main path.
  const path = params.get('worktreePath') ?? directory;
  return { directory, path, branch };
}

/** Where a session started: the machine and folder it runs in. Null for a new
 *  worktree, whose folder only exists once the session has made it. */
export interface StartedIn {
  machineId: string;
  /** As picked (`~` allowed), with the home dir to expand it. */
  cwd: string;
  homeDir: string | null;
}

/** The composer drawn inside something else (a new chat tab in a session's
 *  workspace) rather than as the page: no header or side panel of its own,
 *  the folder taken from `params` instead of the URL, its own draft, and the
 *  session handed to `onStarted` instead of navigated to. */
export interface NewSessionEmbed {
  /** The same keys the page reads off its URL (`directory`, `machineId`,
   *  `worktreePath`, `worktreeBranch`). Keep it the same object across renders. */
  params: URLSearchParams;
  draftKey: string;
  /** This composer is the one in use: the window-wide shortcut and paste go
   *  to it. */
  focused: boolean;
  onStarted: (instanceId: string, startedIn: StartedIn | null) => void;
}

function NewSessionContent({ embed }: { embed?: NewSessionEmbed }) {
  const router = useRouter();
  const urlParams = useSearchParams();
  const searchParams = embed?.params ?? urlParams;
  const draftKey = embed?.draftKey;
  const windowInputs = embed ? embed.focused : true;
  const onStartedRef = useRef(embed?.onStarted);
  onStartedRef.current = embed?.onStarted;
  const embedded = embed !== undefined;
  // `?directory=` preselects the project folder (the sidebar's per-project "+").
  // Held in a ref and consumed once, so a later machine reload falls back to
  // that machine's own default instead of snapping back to the link's folder.
  const directoryParam = searchParams.get('directory');
  const pendingDirectoryRef = useRef<string | null>(directoryParam);
  // `?projectId=` (a sidebar project with no session yet) stands in for
  // `?directory=`: the project-link effect below resolves the project's folder
  // per machine. The ref tells loadMachines a link is coming, so it doesn't
  // carry the persisted folder's worktree/task context over either.
  const projectIdParam = searchParams.get('projectId');
  const pendingProjectLinkRef = useRef<string | null>(projectIdParam);
  // With `?projectId=`, the machine of that project's newest session (the
  // sidebar knows it): preferred after this computer when picking where the
  // session starts (`pickProjectMachine`).
  const recentMachineIdParam = searchParams.get('recentMachineId');
  // The sidebar's per-worktree "+" links here with `?directory=<project root>
  // &worktreePath=<worktree>&worktreeBranch=<branch>`; we land on the project's
  // folder with that worktree preselected instead of "current branch". The
  // folder chip is the project, never the worktree (`directory` is normalised
  // that way below too). Consumed once (see the clear effect below), so a later
  // directory change falls back to the normal "none" default. An older link
  // that put the worktree itself in `directory` (no `worktreePath`) is handled
  // by the normalisation effect once the daemon reports the repo's main path.
  const pendingWorktreeRef = useRef<PendingWorktreePreselect | null>(
    readWorktreePreselect(searchParams),
  );
  // `?machineId=` / `?agent=` come from a fork (the chat page's per-message
  // fork button): a forked session must land on the SAME machine and agent as
  // the session it continues, otherwise the carried-over paths are meaningless.
  // The sidebar's checkout "+" sends `?machineId=` too, for the same reason:
  // its `?directory=` is a path on that machine. Machine is snapshotted into a
  // ref and consumed once by loadMachines, like `?directory=` (and re-applied
  // with it by the link effect below); agent is applied in the
  // config-hydration effect below.
  const machineIdParam = searchParams.get('machineId');
  const pendingMachineRef = useRef<string | null>(machineIdParam);
  const agentParam = searchParams.get('agent');
  // `?fork=1` marks the chat-history payload in sessionStorage as ours to pick
  // up (kept out of the URL — a transcript is far too big for a query string).
  const forkParam = searchParams.get('fork');
  // `?annotations=1`: the chat page's "Continue in new session" left the
  // selected text in sessionStorage the same way (lib/chat-annotations.ts).
  const annotationsParam = searchParams.get('annotations');

  // `?taskId=` (the Tasks page's "Start session" action) preselects the Task
  // chip. Read reactively rather than snapshotted into a ref at first render
  // like the link params above: this page renders inside a Suspense boundary under PPR
  // (`experimental.ppr`, next.config.ts), so `useSearchParams()` can resolve a
  // render late and a first-render snapshot latches `null` and drops the link.
  // `consumedTaskIdRef` keeps it single-shot — once loaded, clearing the chip
  // must not re-select the task on the next render.
  const taskIdParam = searchParams.get('taskId');
  // Sub-task ids chosen in the Tasks "Start session" dialog, carried via URL.
  const subtaskIdsParam = searchParams.get('subtasks');
  const selectedSubtaskIds = useMemo(
    () =>
      new Set(
        (subtaskIdsParam ?? '')
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean),
      ),
    [subtaskIdsParam],
  );
  const consumedTaskIdRef = useRef<string | null>(null);
  // `${taskId}:${machineId}` pairs whose project folder has already been
  // applied — see the resolution effect below.
  const appliedTaskDirectoriesRef = useRef<Set<string>>(new Set());
  // Persisted setup restore (machine/dir already handled inline; these carry the
  // one-shot worktree + task restores):
  //  - a persisted worktree can't be applied until its machine+directory land,
  //    so it's armed here in loadMachines and consumed by the clear/restore
  //    effect once they match (mirrors pendingWorktreeRef for the sidebar link);
  //  - restoredTaskId dedupes the persisted-task fetch to one shot and lets the
  //    async result bail if the user has since picked/cleared a task.
  const pendingWorktreeRestoreRef = useRef<
    { machineId: string; directory: string; mode: WorktreeMode; path: string | null; branch: string | null } | null
  >(null);
  const restoredTaskIdRef = useRef<string | null>(null);
  // Gates the reactive setup-persist effect: stays false until the first machine
  // load restores machine+directory, so we never overwrite the stored setup with
  // empty pre-hydration state.
  const hydratedRef = useRef(false);
  const { api, refreshData } = useAgentDashboard();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const promptContainerRef = useRef<HTMLDivElement>(null);

  const [machines, setMachines] = useState<MachineSummary[]>([]);
  const [isLoadingMachines, setIsLoadingMachines] = useState(false);
  const [selectedMachineId, setSelectedMachineId] = useState<string>('');
  // The folder to work in: a project's root or a subfolder of it — never a
  // worktree path (a typed/linked worktree is normalised back to its repo with
  // the worktree selected below). Persisted; the spawn cwd is derived from
  // this + the checkout at submit and never stored.
  const [directory, setDirectory] = useState('');
  // A project the user picked (or followed a link to) that has no folder on
  // the selected machine yet: the "Set project location" dialog asks where it
  // lives there. Null while closed.
  const [locationTarget, setLocationTarget] = useState<SetProjectLocationTarget | null>(null);
  // The computer the desktop app runs on: a project link prefers it. Settled
  // at once in a browser; links wait for it in the app.
  const { id: localMachineId, resolved: localMachineResolved } = useLocalMachineId();
  // Worktree selection (only when the machine advertises worktree support).
  // `none` keeps today's spawn-in-directory behavior.
  const [worktreeMode, setWorktreeMode] = useState<WorktreeMode>('none');
  const [selectedWorktreePath, setSelectedWorktreePath] = useState<string | null>(null);
  // Branch of the selected existing worktree, for the chip label (the path
  // basename is just the repo name, so it can't stand in for the branch).
  const [selectedWorktreeBranch, setSelectedWorktreeBranch] = useState<string | null>(null);
  // User-chosen branch name for a `new` worktree; empty = the daemon's random
  // slug. Deliberately NOT persisted with the rest of the setup: a name is
  // one-shot (the next session would collide on it), so only the mode carries
  // over between visits.
  const [newWorktreeName, setNewWorktreeName] = useState('');
  const [prompt, setPrompt] = useState('');
  // Chat history carried over by a fork, shown as a removable composer chip and
  // prepended to the first message on submit.
  const [forkContext, setForkContext] = useState<ForkContext | null>(null);
  // Text selected in another session, shown as the annotation pill and folded
  // under the first message on submit.
  const [handoffAnnotations, setHandoffAnnotations] = useState<ChatAnnotation[]>([]);
  // Task seeding this session (plan §6): its title/description + chosen sub-tasks
  // top the first prompt, and the spawned instance is linked back via task_id.
  const [selectedTask, setSelectedTask] = useState<TaskResponse | null>(null);
  // Sub-tasks chosen in the Start-session dialog: seeded into the prompt and
  // advanced to in_progress with the parent when the session starts.
  const [subtasks, setSubtasks] = useState<TaskResponse[]>([]);
  // The user's projects (all machines): the picker lists the ones linked to a
  // folder on the selected machine, the folder chip names the one `directory`
  // falls under, and a selected task resolves to its linked folder below.
  // Archived ones are left out.
  const { projects: allProjects } = useProjects();
  const projects = useMemo(
    () => (allProjects ?? []).filter((p) => !p.is_archived),
    [allProjects],
  );
  // The selected folder's repo as the daemon sees it: its main checkout and
  // linked worktrees. Drives the worktree-path normalisation (a typed or
  // linked worktree path becomes root + "existing" selection), the restore
  // check (a remembered worktree that no longer exists is dropped), and the
  // subfolder carried into a worktree at spawn. Null until fetched, and for a
  // plain folder.
  const [repoListing, setRepoListing] = useState<WorktreeListing | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Catalog seeds from the baked-in fallback so dropdowns render instantly
  // on cold start; the live catalog refreshes in the background (plan §3.11).
  const [catalog, setCatalog] = useState<AgentCatalog>(AGENT_CATALOG_FALLBACK);
  // What the user picked per agent, as stored: never reconciled against a
  // list, so a model this machine's list doesn't have yet (still loading, or
  // only on another machine) is remembered all the same. What the chips show
  // and a spawn sends is `sessionConfig`, worked out from it below.
  const [perAgentConfigs, setPerAgentConfigs] = useState<Record<string, SessionConfig>>({});
  // The same, readable by a save that runs in the commit hydration happens in
  // (a link's machine switch), before the hydrated state has rendered.
  const perAgentConfigsRef = useRef(perAgentConfigs);
  perAgentConfigsRef.current = perAgentConfigs;
  const [activeAgent, setActiveAgent] = useState<string>('claude');
  // Saved agent presets (collab P1). Empty for most users, and the picker then
  // renders exactly as it did before — the "My agents" section only appears
  // once there is something to put in it.
  const [agentProfiles, setAgentProfiles] = useState<AgentProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  // Whether the agent was chosen on this visit (a pick, a preset, a fork link).
  // A remembered agent was not, so it may be swapped for one the machine has.
  const agentPickedRef = useRef(false);
  // The open row of the no-agent install list. Its own state, not
  // `activeAgent`: the page always holds some agent (Claude Code by default),
  // and mirroring that would open its row as if it were the recommended pick.
  // A pick made here or in the composer's picker opens that row.
  const [installPick, setInstallPick] = useState<string | null>(null);
  // Names the team sections of the picker (a team's agents, §3.6). Only
  // fetched once there is a team agent to label.
  const hasTeamAgents = agentProfiles.some((p) => p.team_id);
  const { data: teams } = useSWR<TeamSummary[]>(
    api && hasTeamAgents ? TEAMS_KEY : null,
    () => api!.listTeams(),
    { shouldRetryOnError: false },
  );
  // Selected machine's cached real per-agent model (and mode) lists, fetched
  // lazily so the picker can show actual models instead of catalog placeholders.
  const [cachedAgentModels, setCachedAgentModels] = useState<MachineAgentModelsCache>(EMPTY_AGENT_MODELS_CACHE);
  // Which machine's lists `cachedAgentModels` holds, and whether that machine
  // is still re-reading its CLIs. Until both settle, a remembered model the
  // list doesn't name is kept rather than swapped for the default.
  const [agentModelsMachineId, setAgentModelsMachineId] = useState<string | null>(null);
  const [agentModelsRefreshingFor, setAgentModelsRefreshingFor] = useState<string | null>(null);

  // Slash-command + mention state for the prompt box (mirrors the chat input).
  const [showSlashCommands, setShowSlashCommands] = useState(false);
  const [filteredCommands, setFilteredCommands] = useState<SlashCommand[]>([]);
  const [selectedCommandIndex, setSelectedCommandIndex] = useState(0);
  const commandListRef = useRef<HTMLDivElement>(null);
  // Caret the slash menu is anchored to (the "/word" the query came from),
  // captured on the last change so selection replaces the right word even after
  // the textarea blurs on a suggestion click; live selectionStart wins when the
  // field is still focused.
  const slashCaretRef = useRef(0);
  const currentCaret = useCallback(
    () => textareaRef.current?.selectionStart ?? slashCaretRef.current,
    [],
  );
  // Bumped by the Add-to-chat "+" menu's "Mention files" action.
  const [mentionSignal, setMentionSignal] = useState(0);
  // Same, for the menu's "Reference a session or task" row and "#".
  const [referenceSignal, setReferenceSignal] = useState(0);
  // `#` picks for the first message, as in the chat input: only the ones whose
  // token is still in the prompt attach (see `activeReferences`), and they are
  // not persisted with the prompt draft.
  const [pendingRefs, setPendingRefs] = useState<ComposerReference[]>([]);

  // Images attached to the first message. Held locally (File + object-URL
  // preview) and uploaded only once the session exists — see `handleSubmit`.
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([]);
  const pendingImagesRef = useRef<PendingImage[]>([]);
  pendingImagesRef.current = pendingImages;
  // Pending folder references (absolute paths) — desktop "Add folder". Chips,
  // not uploads: expanded to `@path/` text and folded into the prompt on submit.
  const [pendingFolderRefs, setPendingFolderRefs] = useState<string[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Drag-drop onto the composer (mirrors the chat page): dropped files/images
  // become pending attachments and a dropped folder is referenced by @path/
  // (desktop) or its files upload (web) — see `collectComposerDrop`.
  // `dragDepthRef` counts enter/leave across nested children so the overlay
  // doesn't flicker as the cursor crosses them.
  const [isDropTarget, setIsDropTarget] = useState(false);
  const dragDepthRef = useRef(0);
  // Safety net: a drag that ends outside the page (Escape, dropped elsewhere,
  // or dragged back to the file explorer) never fires our own leave/drop, so
  // clear the overlay on any window-level end. `dragend`/`drop` cover a drop
  // somewhere in the window, but an OS file drag that leaves WITHOUT dropping
  // fires neither — `dragend` targets the drag's source node, which lives
  // outside our document. The one event that does fire when the pointer exits
  // the viewport is a window-level `dragleave` whose `relatedTarget` is null
  // (an internal element-to-element move always carries the entered element).
  useEffect(() => {
    if (!isDropTarget) return;
    const reset = () => {
      dragDepthRef.current = 0;
      setIsDropTarget(false);
    };
    const onWindowDragLeave = (e: DragEvent) => {
      if (!e.relatedTarget) reset();
    };
    window.addEventListener('drop', reset);
    window.addEventListener('dragend', reset);
    window.addEventListener('dragleave', onWindowDragLeave);
    return () => {
      window.removeEventListener('drop', reset);
      window.removeEventListener('dragend', reset);
      window.removeEventListener('dragleave', onWindowDragLeave);
    };
  }, [isDropTarget]);

  // Revoke any leftover preview object URLs on unmount.
  useEffect(() => () => {
    pendingImagesRef.current.forEach((img) => URL.revokeObjectURL(img.previewUrl));
  }, []);

  // Transient, self-clearing notice for rejected picks (too large / too many).
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const attachmentErrorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashAttachmentError = useCallback((msg: string) => {
    setAttachmentError(msg);
    if (attachmentErrorTimer.current) clearTimeout(attachmentErrorTimer.current);
    attachmentErrorTimer.current = setTimeout(() => setAttachmentError(null), 5000);
  }, []);
  useEffect(() => () => {
    if (attachmentErrorTimer.current) clearTimeout(attachmentErrorTimer.current);
  }, []);

  const currentMachine = machines.find((m) => m.machine_id === selectedMachineId) || null;

  // Map the worktree selection onto the spawn directory + optional param.
  // The folder's part below the repo root (a monorepo session at
  // `repo/apps/web`) carries into the worktree, so the checkout and the
  // folder stay orthogonal; the daemon's main path is the authority on
  // where the root is, a linked project folder the fallback.
  const currentHomeDir = currentMachine?.home_dir;
  const worktreeSpawn = useMemo(() => {
    const base = directory.trim();
    const subpath =
      (repoListing?.mainPath ? relativeSubpath(base, repoListing.mainPath, currentHomeDir) : null) ??
      resolveProjectForDirectory(base, selectedMachineId, projects, currentHomeDir)?.subpath ??
      '';
    return resolveWorktreeSpawn({
      mode: worktreeMode,
      baseDirectory: base,
      subpath,
      selectedWorktreePath,
      newWorktreeName,
    });
  }, [directory, repoListing, selectedMachineId, projects, currentHomeDir, worktreeMode, selectedWorktreePath, newWorktreeName]);
  // The folder the agent will start in: the selected existing worktree (at the
  // same subfolder), else the picked folder. A `new` worktree only exists once
  // spawned, so until then this is the folder it forks from. The side panel,
  // @-mentions and slash commands read this so they show the checkout the
  // session runs in; `directory` stays the project chip (and drives git status
  // and the worktree listing, which are about the repo, not the checkout).
  const launchDirectory = directory.trim() ? worktreeSpawn.directory : '';
  // The side panel: a workspace's side panel for that folder, before a
  // session exists (a composer in a workspace's tab has that one instead).
  const panel = useNewSessionPanel(
    { machineId: selectedMachineId || null, cwd: launchDirectory || null, homeDir: currentHomeDir ?? null },
    !embedded,
  );
  const panelRef = useRef(panel);
  panelRef.current = panel;

  // The catalog the picker renders: base catalog with the selected machine's
  // cached models/modes merged in (falls back to base when nothing is cached),
  // plus a synthesized entry for every cached agent the static catalog cannot
  // describe (a catalog-added or hand-configured provider), labelled with the
  // daemon's own `agent_labels`.
  const effectiveCatalog = useMemo(
    () => catalogWithCachedModels(catalog, cachedAgentModels.models, {
      modes: cachedAgentModels.modes,
      labels: readAgentLabels(currentMachine),
    }),
    [catalog, cachedAgentModels, currentMachine],
  );

  const agentModelsSettled =
    !!selectedMachineId && agentModelsMachineId === selectedMachineId && agentModelsRefreshingFor !== selectedMachineId;
  const sessionConfig: SessionConfig = useMemo(
    () => reconcileAgainst(perAgentConfigs[activeAgent] ?? { agent: activeAgent }, effectiveCatalog, {
      keepUnlistedModel: !agentModelsSettled,
    }),
    [perAgentConfigs, activeAgent, effectiveCatalog, agentModelsSettled],
  );
  // Which agents the selected machine reports installed. Unknown on a daemon
  // too old to report them, which then gates nothing.
  const machineAvailability = useMemo(
    () => agentAvailability(readAvailableAgents(currentMachine ?? { metadata: null })),
    [currentMachine],
  );
  const selectedAgentMissing = machineAvailability.known && !machineAvailability.isInstalled(activeAgent);
  const selectedProfile = useMemo(
    () => agentProfiles.find((p) => p.id === selectedProfileId) ?? null,
    [agentProfiles, selectedProfileId],
  );
  // Map the (possibly ACP) selected agent onto the three command-bearing types.
  const slashAgentType: AgentType =
    sessionConfig.agent === 'codex' ? 'codex' : sessionConfig.agent === 'opencode' ? 'opencode' : 'claude';
  // Read the machine's live command/skill set the same way the chat composer
  // does: an unconditional `scan-commands` RPC for the selected directory.
  //
  // We deliberately DON'T pass `machine` here. Doing so gates the RPC on the
  // daemon advertising the `command-index` capability in its stored metadata,
  // but that metadata is unreliable — only register/agent-scan persist it (the
  // heartbeat drops the write), so a live daemon that DOES serve `scan-commands`
  // can still look incapable. When the gate false-negatives, the store silently
  // demotes to the CLI-synced DB copy, a single per-(user, agent) row that is
  // NOT scoped to the selected repo — so the current repo's project-local skills
  // (e.g. `<repo>/.claude/skills`) vanish, while the chat page (no gate) shows
  // them. The store still falls back to that DB copy on `no_handler`, so dropping
  // the gate only costs the one-time 3s grace window against a genuinely old daemon.
  const slashMachine = machines.find((m) => m.machine_id === selectedMachineId) || null;
  const slashOnline = slashMachine ? isMachineOnlineShared(slashMachine) : false;
  const { commands: slashCommands } = useSlashCommands({
    agentType: slashAgentType,
    machineId: slashOnline ? (slashMachine?.machine_id ?? null) : null,
    projectPath: toAbsolutePath(launchDirectory || undefined, slashMachine?.home_dir),
  });
  const hasSkills = slashAgentType === 'claude' || slashAgentType === 'opencode' || slashAgentType === 'codex';
  const activeAgentDef = useMemo(() => agentById(effectiveCatalog, sessionConfig.agent), [effectiveCatalog, sessionConfig.agent]);
  const activeModelDef = useMemo<CatalogModel | undefined>(
    () => activeAgentDef?.models?.find((m) => m.id === sessionConfig.model),
    [activeAgentDef, sessionConfig.model],
  );

  // The efforts the selected model takes: what the machine's CLI reported for
  // it, else the catalog's list for the agent. An agent with no list of its
  // own (OpenCode, the ACP agents) gets a "Default" entry first, which sends
  // no effort and leaves the model on its own.
  const activeEffortField = effortField(sessionConfig.agent);
  const visibleEfforts: CatalogEnumEntry[] = useMemo(() => {
    if (!activeAgentDef) return [];
    const choices = effortChoices(activeAgentDef, activeModelDef);
    if (choices.length === 0) return [];
    const agentHasList = !!(activeEffortField === 'reasoning_effort'
      ? activeAgentDef.reasoning_efforts?.length
      : activeAgentDef.thinking_efforts?.length);
    return agentHasList ? choices : [{ id: '', label: 'Default' }, ...choices];
  }, [activeAgentDef, activeModelDef, activeEffortField]);
  // Antigravity: the effort is part of the model id, so its picker switches
  // between the ids of one model.
  const familyEfforts = useMemo(
    () => (activeAgentDef ? familyEffortChoices(activeAgentDef, sessionConfig.model) : []),
    [activeAgentDef, sessionConfig.model],
  );

  const visiblePermission: CatalogEnumEntry[] = useMemo(() => {
    if (!activeAgentDef?.permission_modes?.length) return [];
    const optIns = new Set(activeModelDef?.permission_modes ?? []);
    return activeAgentDef.permission_modes.filter((e) => !e.opt_in || optIns.has(e.id));
  }, [activeAgentDef, activeModelDef]);

  const visibleModes: CatalogEnumEntry[] = activeAgentDef?.modes ?? [];

  // Shared with the session list and the backend's own threshold — see
  // lib/session-liveness.ts. Previously a local copy using a 2-minute window,
  // which disagreed with both the other copy and the server.
  const isMachineOnline = useCallback(
    (machine: MachineSummary) => isMachineOnlineShared(machine),
    []
  );

  const getDisplayName = useCallback((machine: MachineSummary) => {
    return machine.display_name || machine.hostname || `Machine ${machine.machine_id.slice(0, 6)}`;
  }, []);

  // Where a machine starts when nothing is remembered for it: its most recently
  // used project's folder (the backend files the repo root here, never a
  // worktree or subfolder), else its home. Only the *default* reads this —
  // the picker lists projects, not this list.
  const initialDirectoryForMachine = useCallback((machine: MachineSummary) => {
    const meta = machine.metadata as Record<string, unknown> | null | undefined;
    const recent = Array.isArray(machine.recent_directories)
      ? machine.recent_directories
      : meta && Array.isArray(meta.recent_directories)
        ? (meta.recent_directories as unknown[]).map(String)
        : [];
    if (recent.length > 0) return recent[0];
    if (meta && typeof meta.home_dir === 'string' && meta.home_dir.length > 0) return meta.home_dir;
    return '~/';
  }, []);

  // Hydrate persisted per-agent configs once on mount, as stored: reconciling
  // here, against the baked-in catalog, would drop every model only a
  // machine's list names (and the next save would make that permanent).
  useEffect(() => {
    const persisted = loadPersistedSelection();
    perAgentConfigsRef.current = { ...persisted.perAgent };
    setPerAgentConfigs(perAgentConfigsRef.current);
    // A forked session keeps the source session's agent; otherwise resume the
    // last one used.
    const known = (id: string | undefined) => !!id && !!agentById(AGENT_CATALOG_FALLBACK, id);
    if (known(agentParam ?? undefined)) {
      setActiveAgent(agentParam!);
      agentPickedRef.current = true;
    } else if (known(persisted.lastAgent)) {
      setActiveAgent(persisted.lastAgent!);
    }
    // Run once on mount; `agentParam` is a link parameter, not live state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    api.listAgentProfiles()
      .then((list) => { if (!cancelled) setAgentProfiles(list); })
      .catch(() => { /* presets are additive; the picker works without them */ });
    return () => { cancelled = true; };
  }, [api]);

  // Background catalog fetch. The stored configs stay as they are;
  // `sessionConfig` reconciles against whatever catalog is current.
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    api.getAgentCatalog()
      .then((fresh) => { if (!cancelled) setCatalog(fresh); })
      .catch(() => { /* fallback already in state */ });
    return () => { cancelled = true; };
  }, [api]);

  // Warm the browser cache for every agent logo as soon as the catalog is
  // known. The Agent dropdown only mounts its items when opened, so without
  // this the non-selected logos would fetch-and-flash on first open; preloading
  // their real (unoptimized) SVG paths means they're already painted by then.
  useEffect(() => {
    for (const agent of catalog.agents) {
      const logo = getAgentLogoSrc(agent.id);
      if (logo) preload(logo.src, { as: 'image' });
    }
  }, [catalog]);

  // Fetch the selected machine's cached per-agent model lists so the picker can
  // show its real models. Best-effort: empty on error / no cache → catalog
  // defaults. Clears first so we never show another machine's models in flight.
  useEffect(() => {
    setAgentModelsMachineId(null);
    if (!api || !selectedMachineId) { setCachedAgentModels(EMPTY_AGENT_MODELS_CACHE); return; }
    const machineId = selectedMachineId;
    let cancelled = false;
    setCachedAgentModels(EMPTY_AGENT_MODELS_CACHE);
    api.getMachineAgentModels(machineId)
      .then((cache) => { if (!cancelled) setCachedAgentModels(cache); })
      .catch(() => { /* keep catalog defaults */ })
      .finally(() => { if (!cancelled) setAgentModelsMachineId(machineId); });
    return () => { cancelled = true; };
  }, [api, selectedMachineId]);

  // Opening the page asks the machine to re-read its agent CLIs, once per
  // machine per visit: an agent updated since the daemon started may offer
  // models (or efforts) its cached list doesn't have. Nearly free when nothing
  // changed (the daemon compares each CLI's fingerprint); when something did,
  // the fresh list is already stored by the time the call returns, so one
  // refetch shows it. Old daemons can't, and keep the cached lists.
  const refreshedMachinesRef = useRef<Set<string>>(new Set());
  const selectedMachineIdRef = useRef(selectedMachineId);
  selectedMachineIdRef.current = selectedMachineId;
  const currentMachineOnline = !!currentMachine && isMachineOnlineShared(currentMachine);
  const currentMachineRefreshes = machineSupportsAgentModelsRefresh(currentMachine);
  useEffect(() => {
    if (!api || !selectedMachineId || !currentMachineOnline || !currentMachineRefreshes) return;
    if (refreshedMachinesRef.current.has(selectedMachineId)) return;
    refreshedMachinesRef.current.add(selectedMachineId);
    const machineId = selectedMachineId;
    setAgentModelsRefreshingFor(machineId);
    // No cleanup cancel, as with the auto-probe below: the result is applied
    // only if this machine is still the selected one when it lands.
    rpcRefreshAgentModels(machineId)
      .then((agents) => {
        if (!Object.values(agents).some((a) => a.probed && a.models?.length)) return;
        if (selectedMachineIdRef.current !== machineId) return;
        return api.getMachineAgentModels(machineId).then((cache) => {
          if (selectedMachineIdRef.current === machineId) setCachedAgentModels(cache);
        });
      })
      .catch(() => { /* the cached lists stand */ })
      .finally(() => {
        setAgentModelsRefreshingFor((current) => (current === machineId ? null : current));
      });
  }, [api, selectedMachineId, currentMachineOnline, currentMachineRefreshes]);

  // Auto-probe: an ACP agent's models (and efforts) are only known once one
  // of its sessions has run, or something filled the machine's cache (a
  // Check/Add on the Providers page). When the selected agent has no cached
  // models, the machine is online and its daemon routes `provider-probe`, run
  // one probe in the background and refetch the cache — once per (machine,
  // agent) per page load, never blocking the form. A failed probe leaves the
  // picker as it is; the Providers page is where the failure reason shows. Not
  // for the agents `refresh-agent-models` lists, which list without a session.
  const autoProbedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!api || !selectedMachineId || !currentMachine || !isMachineOnlineShared(currentMachine)) return;
    if (!machineSupportsProviderConfig(currentMachine)) return;
    const agent = activeAgent;
    if (LISTED_WITHOUT_A_SESSION.has(agent)) return;
    if (agentModelsMachineId !== selectedMachineId) return;
    if ((cachedAgentModels.models[agent]?.length ?? 0) > 0) return;
    const key = `${selectedMachineId}:${agent}`;
    if (autoProbedRef.current.has(key)) return;
    autoProbedRef.current.add(key);
    const machineId = selectedMachineId;
    // No effect cleanup on purpose: a probe is an agent's cold start (up to a
    // minute) and `currentMachine` is a fresh object on every heartbeat, so a
    // cancel-on-deps-change would discard most results. Instead the result is
    // applied only if this machine is still the selected one when it lands.
    rpcProviderProbe(machineId, agent)
      .then((probe) => {
        if (!probe.ok || selectedMachineIdRef.current !== machineId) return;
        return api.getMachineAgentModels(machineId).then((cache) => {
          if (selectedMachineIdRef.current === machineId) setCachedAgentModels(cache);
        });
      })
      .catch(() => { /* picker keeps its placeholders */ });
  }, [api, selectedMachineId, currentMachine, activeAgent, agentModelsMachineId, cachedAgentModels]);

  const persistSelection = useCallback(
    (overrides?: Partial<{ machineId: string; agent: string; configs: Record<string, SessionConfig> }>) => {
      savePersistedSelection({
        lastMachineId: overrides?.machineId ?? selectedMachineId,
        lastAgent: overrides?.agent ?? activeAgent,
        perAgent: overrides?.configs ?? perAgentConfigsRef.current,
      });
    },
    [selectedMachineId, activeAgent],
  );

  // The machines as `pickProjectMachine` reads them, online first (the order
  // `machines` is kept in).
  const machineChoices = useMemo(
    () => machines.map((m) => ({ machine_id: m.machine_id, online: isMachineOnline(m) })),
    [machines, isMachineOnline],
  );

  // Start in `project` where `pickProjectMachine` chose: its folder on that
  // machine, switching to it, or — set up on no online machine — the "Set
  // project location" dialog for that one, with the folder cleared meanwhile
  // so nothing starts in another project's.
  const startProjectOn = useCallback(
    (project: ProjectResponse, choice: ProjectMachineChoice) => {
      if (choice.machineId !== selectedMachineId) {
        setSelectedMachineId(choice.machineId);
        persistSelection({ machineId: choice.machineId });
      }
      if (choice.kind === 'set-up') {
        setDirectory('');
        const machine = machines.find((m) => m.machine_id === choice.machineId);
        if (machine) setLocationTarget({ project, machine });
        return;
      }
      setDirectory(choice.path);
    },
    [selectedMachineId, machines, persistSelection],
  );

  // Patch a single field on the active agent's stored config. Only what the
  // user picked is stored; values a new model doesn't take (an effort, `auto`
  // after switching off Opus 4.7+) fall back in `sessionConfig`, and come back
  // with a model that takes them.
  const updateField = useCallback((patch: Partial<SessionConfig>) => {
    setPerAgentConfigs((prev) => {
      const next: SessionConfig = { ...(prev[activeAgent] ?? {}), ...patch, agent: activeAgent };
      const updated = { ...prev, [activeAgent]: next };
      savePersistedSelection({
        lastMachineId: selectedMachineId,
        lastAgent: activeAgent,
        perAgent: updated,
      });
      return updated;
    });
  }, [activeAgent, selectedMachineId]);

  // Switching agents is a different shape: the new agent has its own
  // remembered config, so just flip the active key.
  const switchAgent = useCallback((nextAgentId: string) => {
    // Picking a raw provider clears any selected preset: the provider is part of
    // an agent's identity (unlike model/effort, which stay editable within it),
    // so a profile whose agent no longer matches is no longer what's running.
    setSelectedProfileId(null);
    agentPickedRef.current = true;
    setInstallPick(nextAgentId);
    setActiveAgent(nextAgentId);
    persistSelection({ agent: nextAgentId });
  }, [persistSelection]);

  /**
   * Apply a saved agent: its config lands in the ordinary per-agent config, so
   * every chip below stays live and the user can tweak one field without
   * "leaving" the preset. A preset is a shortcut, never a cage.
   */
  const applyAgentProfile = useCallback((profile: AgentProfile) => {
    // Stored as the preset has it; `sessionConfig` reconciles it once the
    // machine's lists are in (a preset's model may be one only they name).
    const next: SessionConfig = { ...(profile.config as unknown as SessionConfig), agent: profile.agent };
    agentPickedRef.current = true;
    setActiveAgent(profile.agent);
    setPerAgentConfigs((prev) => ({ ...prev, [profile.agent]: next }));
    setSelectedProfileId(profile.id);
    if (profile.default_machine_id) setSelectedMachineId(profile.default_machine_id);
    persistSelection({ agent: profile.agent });
  }, [persistSelection]);

  // Select/clear the task chip and persist the choice. Marking restoredTaskIdRef
  // supersedes any pending restore so a slow getTask can't overwrite the pick.
  const handleTaskChange = useCallback((task: TaskResponse | null) => {
    setSelectedTask(task);
    restoredTaskIdRef.current = task?.id ?? '';
    savePersistedSelection({ lastTaskId: task?.id });
  }, []);

  // Sort machines so online ones come first, then most-recently-seen first —
  // the dropdown lists them in this order, and the default selection picks the
  // first online (i.e. the freshest online machine) when there's no good
  // persisted choice.
  const sortMachinesOnlineFirst = useCallback(
    (list: MachineSummary[]) => sortMachinesOnlineFirstShared(list),
    [],
  );

  const loadMachines = useCallback(async () => {
    if (!api) {
      setErrorMessage('Unable to connect to the API. Ensure you are signed in.');
      return;
    }
    try {
      setIsLoadingMachines(true);
      setErrorMessage(null);
      const response = await api.listMachines();
      const sorted = sortMachinesOnlineFirst(response);
      setMachines(sorted);
      if (sorted.length > 0) {
        const persisted = loadPersistedSelection();
        const persistedMatch = sorted.find((m) => m.machine_id === persisted.lastMachineId);
        const firstOnline = sorted.find(isMachineOnline);
        // A `?machineId=` link (fork) pins the machine, even offline — landing
        // on a different machine would silently point the carried directory at
        // a path that doesn't exist there.
        const pendingMachineId = pendingMachineRef.current;
        pendingMachineRef.current = null;
        const pendingMachineMatch = pendingMachineId
          ? sorted.find((m) => m.machine_id === pendingMachineId)
          : undefined;
        // Otherwise prefer persisted if it's still online; then the first
        // online; otherwise the first machine in the list (which is offline).
        const preferredMachine =
          pendingMachineMatch ??
          (persistedMatch && isMachineOnline(persistedMatch)
            ? persistedMatch
            : firstOnline ?? sorted[0]);
        setSelectedMachineId(preferredMachine.machine_id);
        const pendingDirectory = pendingDirectoryRef.current;
        pendingDirectoryRef.current = null;
        const projectLinked = pendingProjectLinkRef.current !== null;
        pendingProjectLinkRef.current = null;
        // Restore the directory last used on THIS machine (persisted per
        // `lastMachineId`); a `?directory=` link still wins, and a different
        // machine falls back to its own default.
        // An empty one (a project link cleared it while asking where that
        // project lives) restores nothing.
        const persistedDirectory =
          persisted.lastMachineId === preferredMachine.machine_id
            ? persisted.lastDirectory || undefined
            : undefined;
        const restoredDirectory =
          pendingDirectory ?? persistedDirectory ?? initialDirectoryForMachine(preferredMachine);
        setDirectory(restoredDirectory);
        // Only when the persisted directory is what we actually restored (no
        // link override) do we carry its worktree + task context:
        if (
          !pendingDirectory &&
          !projectLinked &&
          persistedDirectory !== undefined &&
          restoredDirectory === persistedDirectory
        ) {
          // Arm the worktree restore for the clear/restore effect to apply once
          // machine+directory match (skipped for a plain 'none' selection).
          if (persisted.lastWorktree && persisted.lastWorktree.mode !== 'none') {
            pendingWorktreeRestoreRef.current = {
              machineId: preferredMachine.machine_id,
              directory: restoredDirectory,
              mode: persisted.lastWorktree.mode as WorktreeMode,
              path: persisted.lastWorktree.path ?? null,
              branch: persisted.lastWorktree.branch ?? null,
            };
          }
          // Mark the persisted task's folder as already-applied so the
          // task→project-directory effect leaves the restored directory alone
          // (the user's explicit last directory is authoritative).
          if (persisted.lastTaskId) {
            appliedTaskDirectoriesRef.current.add(`${persisted.lastTaskId}:${preferredMachine.machine_id}`);
          }
        }
        hydratedRef.current = true;
      } else {
        setSelectedMachineId('');
        setDirectory('~/');
        // The empty-list notice is derived at render (see `showNoMachinesNotice`)
        // so it clears the instant a daemon connects and returns when the last
        // one drops — rather than being latched here and going stale.
      }
    } catch {
      setMachines([]);
      setSelectedMachineId('');
      setErrorMessage('Failed to load machines. Please try again.');
    } finally {
      setIsLoadingMachines(false);
    }
  }, [api, initialDirectoryForMachine, isMachineOnline, sortMachinesOnlineFirst]);

  const silentRefreshMachines = useCallback(async () => {
    if (!api) return;
    try {
      const response = await api.listMachines();
      setMachines(sortMachinesOnlineFirst(response));
      // A successful fetch clears any stale load error ("Failed to load
      // machines…" / a past spawn failure); the empty-list case is handled by
      // the derived notice, not this banner.
      setErrorMessage(null);
    } catch { /* ignore */ }
  }, [api, sortMachinesOnlineFirst]);

  useEffect(() => { loadMachines(); }, [loadMachines]);

  // What the picker actually resolved to, as a single value both the telemetry
  // and the submit guard can read. Kept in a ref as well as derived at render
  // because `handleSubmit` needs it from inside a callback without taking a
  // dependency on every liveness tick.
  const machineState: MachineState =
    machines.length === 0 ? 'none' : machines.some(isMachineOnline) ? 'online' : 'offline';
  const machineStateRef = useRef(machineState);
  machineStateRef.current = machineState;

  // Which shell this is. Runtime (not the compile-time NEXT_PUBLIC flag) because
  // this page is served by the same bundle on web and desktop.
  const isDesktop = !!getDesktopConfig();

  // `submitBlockedReason` is derived far below, with the other render values —
  // this ref lets `handleSubmit` read it without taking a dependency on every
  // liveness tick.
  const submitBlockedRef = useRef<SubmitBlockedReason | null>(null);

  // Fires once, after the FIRST machine fetch settles — mount-time would report
  // `none` for everybody, since the list is empty on the first render. This is
  // the missing top of the activation funnel: of the people who reach this
  // screen, how many are looking at a machine they can actually launch on.
  useEffect(() => {
    if (isLoadingMachines || !api) return;
    trackNewSessionViewed(machineState, machines.length);
  }, [isLoadingMachines, api, machineState, machines.length]);

  // Re-arm the once-per-mount guards so a later visit is measured again.
  useEffect(() => resetNewSessionGuards, []);

  // Realtime machine list over the shared WebSocket: a daemon connecting or
  // heartbeating broadcasts a `machine-update`, which we fold into the list at
  // once instead of waiting up to 30s for the poll. Reconnect (e.g. tab
  // refocus) re-runs the catch-up fetch, so the list is never stale on return.
  // Disconnect has no frame — that transition is handled by the liveness tick
  // below, not here.
  useMachineStream({
    enabled: !!api,
    onMachineUpdated: useCallback((body: MachineBody) => {
      // The same shape the 30s poll produces, applied the instant a daemon
      // connects or heartbeats, and re-sorted online-first as the poll is.
      setMachines((prev) => sortMachinesOnlineFirstShared(mergeMachineUpdate(prev, body)));
    }, []),
  });

  // When machines appear while the page is open but nothing is selected — the
  // page opened with zero machines (composer disabled) and a daemon has since
  // connected over the WS — run the full loader so the same persisted
  // machine/directory/worktree/task restore path applies, rather than
  // duplicating it. loadMachines selects a machine, so this can't re-fire once
  // it lands (and won't fire in the normal case where a machine is already
  // selected).
  useEffect(() => {
    if (isLoadingMachines || selectedMachineId || machines.length === 0) return;
    void loadMachines();
  }, [machines.length, selectedMachineId, isLoadingMachines, loadMachines]);

  // Liveness clock. `isMachineOnline` is a function of elapsed time since the
  // last heartbeat, and the backend emits NO event when a daemon goes offline —
  // it simply stops beating. Without a periodic re-render the online dot would
  // keep claiming a dead machine is up until the next poll happened to re-render
  // the component. A cheap tick (no network) forces the online→offline flip on
  // schedule; connect is already instant via the WS stream above.
  const [, forceLivenessTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => forceLivenessTick((n) => n + 1), 15_000);
    return () => clearInterval(id);
  }, []);

  // Consume `?taskId=` once: fetch the task and preselect the Task chip. The
  // user can still deselect it or add extra prompt text before submitting.
  //
  // Deliberately NOT cancel-guarded. `api` is already non-null when this page
  // mounts (AgentDashboardProvider lives in the dashboard layout and survives
  // the client-side nav from /dashboard/tasks), so the fetch starts on the
  // mount pass — the one React StrictMode double-invokes in dev. A guard that
  // discards the first run's response strands the chip empty: the second run
  // returns synchronously at the `consumed` check below, long before the first
  // response lands, so there is nothing left to retry. `consumedTaskIdRef` is
  // the whole dedupe — one fetch per id, its result always applied.
  useEffect(() => {
    if (!api || !taskIdParam || consumedTaskIdRef.current === taskIdParam) return;
    consumedTaskIdRef.current = taskIdParam;
    api
      .getTask(taskIdParam)
      .then(setSelectedTask)
      .catch((error) => {
        // Re-arm so a transient failure can be retried on the next render.
        consumedTaskIdRef.current = null;
        console.error('Failed to load the linked task:', error);
      });
  }, [api, taskIdParam]);

  // Restore the task chip selected on a previous visit (persisted, cleared on
  // submit). A `?taskId=` link wins, so this only runs without one. Single-shot
  // via restoredTaskIdRef; the async result bails if the user has since
  // picked/cleared a task, and a deleted task self-heals by forgetting it.
  useEffect(() => {
    if (!api || taskIdParam || restoredTaskIdRef.current !== null) return;
    const persistedTaskId = loadPersistedSelection().lastTaskId;
    if (!persistedTaskId) return;
    restoredTaskIdRef.current = persistedTaskId;
    api
      .getTask(persistedTaskId)
      .then((task) => {
        if (restoredTaskIdRef.current === persistedTaskId) setSelectedTask(task);
      })
      .catch(() => {
        savePersistedSelection({ lastTaskId: undefined });
      });
  }, [api, taskIdParam]);

  // Resolve the sub-tasks the user picked in the Tasks "Start session" dialog
  // (their ids arrive via `?subtasks=`). There's no parent_task_id filter on the
  // list endpoint, so fetch the task's project and keep the chosen children
  // (sub-tasks inherit the parent's project when created in Tasks). Only applies
  // to the task named in the URL — switching tasks via the chip picker clears it.
  useEffect(() => {
    if (
      !api ||
      !selectedTask ||
      selectedTask.id !== taskIdParam ||
      selectedSubtaskIds.size === 0
    ) {
      setSubtasks([]);
      return;
    }
    let cancelled = false;
    // An unfiled parent's children are unfiled too: list everything and filter.
    api
      .listTasks({ projectId: selectedTask.project_id ?? undefined })
      .then((all) => {
        if (cancelled) return;
        const children = all
          .filter((t) => t.parent_task_id === selectedTask.id && selectedSubtaskIds.has(t.id))
          .sort(
            (a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at),
          );
        setSubtasks(children);
      })
      .catch((error) => {
        if (!cancelled) console.error('Failed to load sub-tasks for the prompt:', error);
      });
    return () => {
      cancelled = true;
    };
  }, [api, selectedTask, taskIdParam, selectedSubtaskIds]);

  // A project can be linked to a folder per machine (Tasks → ⚙ → Projects).
  // When a task is selected — from `?taskId=` or the chip picker — point this
  // session at its project's folder. Precedence:
  //   1. an explicit `?directory=` wins (the user clicked a specific folder in
  //      the sidebar, so the link must not override it);
  //   2. the link for the machine that's already selected, then for this
  //      computer, then for any *online* machine, switching to it;
  //   3. set up on no online machine: ask where it lives on the selected one
  //      (else this computer, else any online machine);
  //   4. an offline-only link is left alone so the existing "machine
  //      offline" messaging stays authoritative rather than stranding the
  //      user there, and the machine's own default directory stands.
  // Applied at most once per (task, machine) pair so a folder the user edits
  // afterwards is never clobbered, while switching machines still re-resolves.
  useEffect(() => {
    if (!selectedTask || directoryParam || projectIdParam || machines.length === 0) return;
    if (!localMachineResolved) return;
    const key = `${selectedTask.id}:${selectedMachineId}`;
    if (appliedTaskDirectoriesRef.current.has(key)) return;

    const project = projects.find((p) => p.id === selectedTask.project_id);
    if (!project) return;
    // The machine already selected first (the user may have picked it), then
    // this computer; a machine that has the project beats asking where it
    // lives (`pickProjectMachine`).
    const choice = pickProjectMachine(project, machineChoices, [selectedMachineId, localMachineId]);
    if (!choice || choice.kind === 'offline') return;
    appliedTaskDirectoriesRef.current.add(key);
    appliedTaskDirectoriesRef.current.add(`${selectedTask.id}:${choice.machineId}`);
    startProjectOn(project, choice);
  }, [
    selectedTask,
    projects,
    machines,
    machineChoices,
    selectedMachineId,
    localMachineId,
    localMachineResolved,
    directoryParam,
    projectIdParam,
    startProjectOn,
  ]);

  useEffect(() => {
    const id = setInterval(silentRefreshMachines, MACHINE_REFRESH_INTERVAL_MS);
    return () => clearInterval(id);
  }, [silentRefreshMachines]);

  useEffect(() => {
    if (textareaRef.current) textareaRef.current.focus();
  }, []);

  // Restore an unsent prompt drafted on a previous visit; re-run the auto-resize
  // so a multi-line draft isn't clipped to one row. A `?prompt=` seed (e.g. the
  // Skills tab's "install/create a skill" button) takes precedence and is
  // consumed once — see the effect below.
  const seededPromptRef = useRef(false);
  useEffect(() => {
    if (seededPromptRef.current) return;
    const draft = loadPromptDraft(draftKey);
    if (draft) {
      setPrompt(draft);
      requestAnimationFrame(autoResizeTextarea);
    }
    // Run once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Seed the prompt from a `?prompt=` param (deep link from another tab, e.g.
  // Skills → "Install or create a skill: "). Single-shot, and it strips only the
  // `prompt` param afterward so a refresh/back doesn't re-seed over the user's
  // edits while leaving any sibling params (taskId, directory) intact.
  useEffect(() => {
    if (seededPromptRef.current) return;
    const seed = searchParams.get('prompt');
    if (!seed) return;
    seededPromptRef.current = true;
    setPrompt(seed);
    savePromptDraft(seed, draftKey);
    requestAnimationFrame(autoResizeTextarea);
    const params = new URLSearchParams(Array.from(searchParams.entries()));
    params.delete('prompt');
    const qs = params.toString();
    router.replace(`/dashboard/sessions/new${qs ? `?${qs}` : ''}`, { scroll: false });
    // autoResizeTextarea is a stable post-mount callback; listing it would force
    // this before its declaration below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, router]);

  // Pick up the transcript a fork left in sessionStorage. Kept there (rather
  // than cleared on read) so a reload of this `?fork=1` URL restores the chip;
  // it is dropped when the session actually spawns, or when the user removes
  // the chip.
  const consumedForkRef = useRef(false);
  useEffect(() => {
    if (consumedForkRef.current || forkParam !== '1') return;
    consumedForkRef.current = true;
    const stored = loadForkContext();
    if (stored) setForkContext(stored);
  }, [forkParam]);

  const removeForkContext = useCallback(() => {
    setForkContext(null);
    clearForkContext();
  }, []);

  // Same lifecycle as the fork payload: kept in sessionStorage so a reload of
  // `?annotations=1` restores the pill (edits included), dropped on spawn or
  // once the last annotation is removed.
  const consumedAnnotationsRef = useRef(false);
  useEffect(() => {
    if (consumedAnnotationsRef.current || annotationsParam !== '1') return;
    consumedAnnotationsRef.current = true;
    setHandoffAnnotations(loadAnnotationHandoff());
  }, [annotationsParam]);

  const updateHandoffAnnotations = useCallback(
    (update: (annotations: ChatAnnotation[]) => ChatAnnotation[]) => {
      setHandoffAnnotations((prev) => {
        const next = update(prev);
        saveAnnotationHandoff(next);
        return next;
      });
    },
    [],
  );
  const updateHandoffComment = useCallback(
    (id: string, comment: string) =>
      updateHandoffAnnotations((list) => list.map((a) => (a.id === id ? { ...a, comment: comment.trim() } : a))),
    [updateHandoffAnnotations],
  );
  const removeHandoffAnnotation = useCallback(
    (id: string) => updateHandoffAnnotations((list) => list.filter((a) => a.id !== id)),
    [updateHandoffAnnotations],
  );
  const clearHandoffAnnotations = useCallback(() => {
    setHandoffAnnotations([]);
    clearAnnotationHandoff();
  }, []);

  // A worktree selection is tied to a specific machine + directory; clear it
  // whenever either changes so a stale path can't carry into a different repo.
  // Exception: a pending preselection from the sidebar's per-worktree "+" — when
  // the directory it targets first lands, apply it instead of clearing (consumed
  // once so subsequent directory edits clear normally).
  useEffect(() => {
    // A typed name belongs to one repo as much as a path does — every branch
    // below starts it over.
    setNewWorktreeName('');
    const preselect = pendingWorktreeRef.current;
    if (preselect && preselect.directory === directory) {
      pendingWorktreeRef.current = null;
      setWorktreeMode('existing');
      setSelectedWorktreePath(preselect.path);
      setSelectedWorktreeBranch(preselect.branch);
      return;
    }
    // A persisted worktree restore (armed in loadMachines) applies once its
    // machine+directory land; any other change falls through to the clear below.
    const restore = pendingWorktreeRestoreRef.current;
    if (restore && restore.machineId === selectedMachineId && restore.directory === directory) {
      pendingWorktreeRestoreRef.current = null;
      setWorktreeMode(restore.mode);
      setSelectedWorktreePath(restore.path);
      setSelectedWorktreeBranch(restore.branch);
      return;
    }
    // Non-matching machine/directory change: drop any armed restore so a stale
    // one can't fire if the user later returns to that exact path.
    pendingWorktreeRestoreRef.current = null;
    setWorktreeMode('none');
    setSelectedWorktreePath(null);
    setSelectedWorktreeBranch(null);
  }, [selectedMachineId, directory]);

  // Re-apply the sidebar's per-project / per-worktree "+" link when it changes
  // while this page is ALREADY mounted. On a fresh navigation, loadMachines
  // (directory) and the worktree effect above (branch) consume these params
  // once at mount via pendingDirectoryRef/pendingWorktreeRef. But clicking a
  // different group's "+" pushes the same route with a new `?directory=`, which
  // does NOT remount the page — `useSearchParams()` updates, yet those refs are
  // already spent, so without this the URL changes and the chips don't. We
  // re-arm the same pendingWorktreeRef the mount path uses, then set the
  // directory (and the machine the link names, in the same render); the
  // worktree clear/restore effect above fires on that change and applies the
  // branch (or resets to `none` for a plain project link) in step.
  //
  // `appliedDirectoryLinkRef` is seeded with the mount-time link so this skips
  // what loadMachines already applied, and dedupes repeat clicks of the same
  // "+". The machine is part of the key: two machines' "main" rows can link
  // the same `~/…` path. Deliberately does NOT strip the param (a refresh
  // should re-preselect, matching cold-nav). A link without a machine leaves
  // the selected one, as the cold-nav path does.
  const worktreePathParam = searchParams.get('worktreePath');
  const worktreeBranchParam = searchParams.get('worktreeBranch');
  const directoryLinkKey = directoryParam
    ? `${machineIdParam ?? ''}|${directoryParam}|${worktreePathParam ?? ''}|${worktreeBranchParam ?? ''}`
    : null;
  const appliedDirectoryLinkRef = useRef<string | null>(directoryLinkKey);
  // The project link last applied (below). Each kind of link clears the
  // other's, so going back to a link already followed applies it again.
  const appliedProjectLinkRef = useRef<string | null>(null);
  useEffect(() => {
    if (!directoryParam || !directoryLinkKey) return;
    if (appliedDirectoryLinkRef.current === directoryLinkKey) return;
    // A link naming a machine waits for the list, to switch to it.
    if (machineIdParam && machines.length === 0) return;
    appliedDirectoryLinkRef.current = directoryLinkKey;
    appliedProjectLinkRef.current = null;
    pendingWorktreeRef.current = readWorktreePreselect(searchParams);
    if (
      machineIdParam &&
      machineIdParam !== selectedMachineId &&
      machines.some((m) => m.machine_id === machineIdParam)
    ) {
      setSelectedMachineId(machineIdParam);
      persistSelection({ machineId: machineIdParam });
    }
    setDirectory(directoryParam);
  }, [
    directoryParam,
    directoryLinkKey,
    machineIdParam,
    machines,
    selectedMachineId,
    persistSelection,
    searchParams,
  ]);

  // `?projectId=` (the sidebar's project "+"): start at that project's folder
  // on an online machine that has it — this computer first, then the machine
  // of its newest session (`?recentMachineId=`), then the selected one —
  // switching to it. Set up on no online machine: ask where it lives on one.
  // Only on offline machines: its folder there, so the offline notice says
  // why nothing can start rather than leaving another project's folder in
  // place. Waits for loadMachines' restore (hydratedRef: a `machine-update`
  // frame can fill `machines` before it lands), which it then overrides, for
  // the project list and for this computer's id; applied once per link.
  useEffect(() => {
    if (!projectIdParam || directoryParam || !hydratedRef.current || !localMachineResolved) return;
    if (appliedProjectLinkRef.current === projectIdParam) return;
    const project = projects.find((p) => p.id === projectIdParam);
    if (!project) return;
    appliedProjectLinkRef.current = projectIdParam;
    appliedDirectoryLinkRef.current = null;
    const choice = pickProjectMachine(project, machineChoices, [
      localMachineId,
      recentMachineIdParam,
      selectedMachineId,
    ]);
    if (choice) startProjectOn(project, choice);
  }, [
    projectIdParam,
    directoryParam,
    recentMachineIdParam,
    projects,
    machineChoices,
    selectedMachineId,
    localMachineId,
    localMachineResolved,
    startProjectOn,
  ]);

  // Persist the machine/directory/worktree setup whenever it changes, so it is
  // restored on the next visit (agent + per-agent config persist separately via
  // updateField/switchAgent; task persists in its own handlers). Gated on
  // hydration so the empty pre-load state never overwrites the stored setup, and
  // `savePersistedSelection` merges so this leaves the agent fields untouched.
  useEffect(() => {
    if (!hydratedRef.current) return;
    savePersistedSelection({
      lastMachineId: selectedMachineId,
      lastDirectory: directory,
      lastWorktree:
        worktreeMode === 'none'
          ? undefined
          : { mode: worktreeMode, path: selectedWorktreePath, branch: selectedWorktreeBranch },
    });
  }, [selectedMachineId, directory, worktreeMode, selectedWorktreePath, selectedWorktreeBranch]);

  const autoResizeTextarea = useCallback(() => {
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.style.height = 'auto';
      const newHeight = Math.max(36, Math.min(textarea.scrollHeight, 128));
      textarea.style.height = newHeight + 'px';
    }
  }, []);

  useEffect(() => { autoResizeTextarea(); }, [prompt, autoResizeTextarea]);

  // ⌘L (Ctrl+L on Windows) focuses the prompt — same shortcut the chat page
  // uses (desktop only; rebindable in Settings → Keyboard shortcuts). Capture
  // phase so a focused terminal/mention list can't eat it. `showFocusHint`
  // gates the placeholder-side hint to desktop, set post-mount so the SSR pass
  // stays consistent.
  const [showFocusHint, setShowFocusHint] = useState(false);
  useEffect(() => {
    if (getDesktopConfig() === null) return;
    setShowFocusHint(true);
    if (!windowInputs) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesShortcut(event, 'focus-chat')) return;
      event.preventDefault();
      textareaRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [windowInputs]);

  // Scroll the highlighted slash command into view on keyboard navigation.
  useEffect(() => {
    if (showSlashCommands && commandListRef.current) {
      const el = commandListRef.current.children[selectedCommandIndex] as HTMLElement | undefined;
      el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [selectedCommandIndex, showSlashCommands]);

  // Close the slash dropdown on outside click / Escape.
  useEffect(() => {
    if (!showSlashCommands) return;
    const onClick = (e: MouseEvent) => {
      if (promptContainerRef.current && !promptContainerRef.current.contains(e.target as Node)) {
        setShowSlashCommands(false);
      }
    };
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowSlashCommands(false);
    };
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onEscape);
    };
  }, [showSlashCommands]);

  // Prompt change: keep the existing resize, then run the same "/" prefix
  // slash-command detection the chat input uses.
  const handlePromptChange = useCallback((value: string) => {
    setPrompt(value);
    savePromptDraft(value, draftKey);
    autoResizeTextarea();
    // Caret-aware slash detection (mirrors the chat input): fires on a
    // "/command" word typed mid-draft and filters by that word alone, so an
    // existing draft or a typed argument no longer suppresses the menu.
    const caret = textareaRef.current?.selectionStart ?? value.length;
    const { active, query } = detectSlashCommand(value, caret);
    if (active) {
      slashCaretRef.current = caret;
      const matches = slashCommands.filter((cmd) => slashCommandMatches(cmd, query));
      setFilteredCommands(matches);
      setShowSlashCommands(matches.length > 0);
      setSelectedCommandIndex(0);
    } else {
      setShowSlashCommands(false);
    }
  }, [autoResizeTextarea, slashCommands]);

  // Add-to-chat "+" → "Mention files": insert "@" + open the mention panel.
  const handleInsertMention = useCallback(() => {
    setShowSlashCommands(false);
    setMentionSignal((n) => n + 1);
  }, []);

  // Add-to-chat "+" → "Reference a session or task": the same trick with "#".
  const handleInsertReference = useCallback(() => {
    setShowSlashCommands(false);
    setReferenceSignal((n) => n + 1);
  }, []);

  // A `#` row was picked: record the panel's one-line fallback now, upgrade it
  // to the full block when the expansion lands (mirrors the chat input).
  const handleReferencePick = useCallback((item: ReferenceCandidate) => {
    setPendingRefs((prev) => addReference(prev, candidateToComposerReference(item)));
    api
      ?.getReference(item.kind, item.id)
      .then((detail) => {
        setPendingRefs((prev) =>
          prev.map((r) =>
            r.kind === detail.kind && r.id === detail.id
              ? toComposerReference(detail)
              : r,
          ),
        );
      })
      .catch(() => {
        /* Keep the panel's own line; see candidateToComposerReference. */
      });
  }, [api]);

  // Add-to-chat "+" → "Add folder": desktop only. Native OS folder picker →
  // add the chosen folder as a chip (deduped); it becomes an @path/ reference
  // in the prompt on submit. Hidden on web (no real filesystem paths).
  const handleInsertFolder = useCallback(() => {
    const bridge = getDesktopShellBridge();
    if (!bridge) return;
    setShowSlashCommands(false);
    void bridge.pickFolder().then((path) => {
      if (!path) return;
      setPendingFolderRefs((prev) => (prev.includes(path) ? prev : [...prev, path]));
    });
  }, []);

  const removeFolderRef = useCallback((path: string) => {
    setPendingFolderRefs((prev) => prev.filter((p) => p !== path));
  }, []);

  // Add-to-chat "+" → "Add files": open the system file picker. Deferred a
  // frame so the dropdown closes before the (focus-stealing) dialog opens.
  const handleAddFiles = useCallback(() => {
    requestAnimationFrame(() => fileInputRef.current?.click());
  }, []);

  // Core add path shared by the file picker and the drag-drop handler: applies
  // the per-message count/size caps, then holds each survivor as a local
  // preview (uploaded only once the session exists — see `handleSubmit`).
  const addPickedFiles = useCallback((picked: File[]) => {
    if (picked.length === 0) return;
    const room = MAX_ATTACHMENTS_PER_MESSAGE - pendingImagesRef.current.length;
    if (room <= 0) {
      flashAttachmentError(`You can attach up to ${MAX_ATTACHMENTS_PER_MESSAGE} files per message.`);
      return;
    }
    const withinSize = picked.filter((file) => file.size <= MAX_ATTACHMENT_BYTES);
    const selected = withinSize.slice(0, room);
    if (withinSize.length < picked.length) {
      flashAttachmentError(`Files over ${MAX_ATTACHMENT_BYTES / (1024 * 1024)}MB were skipped.`);
    } else if (selected.length < picked.length) {
      flashAttachmentError(`Only ${MAX_ATTACHMENTS_PER_MESSAGE} files can be attached per message.`);
    }
    for (const file of selected) {
      const key = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setPendingImages((prev) => [...prev, {
        key,
        file,
        previewUrl: URL.createObjectURL(file),
        isImage: file.type.startsWith('image/'),
      }]);
    }
  }, [flashAttachmentError]);

  const handleFilesSelected = useCallback((files: FileList | null) => {
    if (files) addPickedFiles(Array.from(files));
    // Allow re-picking the same file later.
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, [addPickedFiles]);

  // Ctrl/⌘+V of a screenshot attaches it, under the same caps as the picker.
  // A clipboard carrying text still pastes text (see `collectComposerPaste`).
  const handlePaste = useCallback((event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const { files, handled } = collectComposerPaste(event.clipboardData);
    if (!handled) return;
    event.preventDefault();
    addPickedFiles(files);
  }, [addPickedFiles]);

  // Same document-level fallback as the session composer: a screenshot is taken
  // in another app, so the window often has nothing focused when the user
  // pastes. Never takes a paste aimed at a field that accepts typing.
  useEffect(() => {
    if (isSubmitting || !windowInputs) return;
    const onDocumentPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || pasteTargetIsEditable(event.target)) return;
      const { files, handled } = collectComposerPaste(event.clipboardData);
      if (!handled) return;
      event.preventDefault();
      addPickedFiles(files);
      textareaRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener('paste', onDocumentPaste);
    return () => document.removeEventListener('paste', onDocumentPaste);
  }, [isSubmitting, windowInputs, addPickedFiles]);

  // Add desktop-resolved folder paths from a drop as chips (deduped), the same
  // shape the "Add folder" action produces — expanded to @path/ on submit.
  const addDroppedFolderRefs = useCallback((paths: string[]) => {
    if (paths.length === 0) return;
    setPendingFolderRefs((prev) => {
      const next = [...prev];
      for (const path of paths) if (!next.includes(path)) next.push(path);
      return next;
    });
  }, []);

  const removeImage = useCallback((key: string) => {
    setPendingImages((prev) => {
      const target = prev.find((img) => img.key === key);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((img) => img.key !== key);
    });
  }, []);

  // Add-to-chat "+" → commands: insert "/" and surface the full command list.
  const handleInsertSlash = useCallback(() => {
    const next = prompt.trim().length === 0 ? '/' : `/ ${prompt}`;
    setPrompt(next);
    savePromptDraft(next, draftKey);
    setFilteredCommands(slashCommands);
    setShowSlashCommands(slashCommands.length > 0);
    setSelectedCommandIndex(0);
    // Caret parks right after the "/" (before any preserved draft) so the next
    // keystroke filters the command word — where the menu is anchored.
    slashCaretRef.current = 1;
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus({ preventScroll: true });
        el.setSelectionRange(1, 1);
      }
    });
  }, [prompt, slashCommands]);

  const handleSubmit = useCallback(async () => {
    if (isSubmitting) return;
    // A blocked press is a real event, not a no-op. The reason is already on
    // screen, in the banner directly above the composer, so the press adds no new
    // UI — but the send button stays clickable rather than `disabled` so the
    // press is measurable at all: a disabled button fires no onClick, which is
    // why this leak was invisible for seven weeks.
    const blocked = submitBlockedRef.current;
    if (blocked) {
      trackSubmitBlocked(blocked, machineStateRef.current);
      return;
    }
    if (!api || !selectedMachineId || !directory.trim()) return;

    // The picker greys out profiles an out-of-date machine can't carry, but the
    // machine can be switched *after* one is chosen. Refuse rather than spawn an
    // agent that silently loses its instructions.
    if (selectedProfile) {
      const machineForProfile = machines.find((m) => m.machine_id === selectedMachineId);
      const blocked = agentProfileBlockedReason(selectedProfile, machineForProfile);
      if (blocked) {
        setErrorMessage(blocked);
        return;
      }
    }

    // Where the user launched from. Spawning is async (RPC + waitForEntity), and
    // if they navigate away before it finishes we must not yank them to the new
    // session — see openCreatedSession below.
    const startPath = currentPathname();
    const startMachine = machines.find((m) => m.machine_id === selectedMachineId) ?? null;
    const startedIn: StartedIn | null =
      worktreeMode === 'new' || !launchDirectory
        ? null
        : { machineId: selectedMachineId, cwd: launchDirectory, homeDir: startMachine?.home_dir ?? null };

    try {
      setIsSubmitting(true);
      setErrorMessage(null);

      const trimmedPrompt = prompt.trim();
      // A selected task seeds the prompt: task title/body + open sub-tasks on
      // top, any extra typed prompt below (plan §6).
      const composedPrompt = selectedTask
        ? composeTaskPrompt(selectedTask, subtasks, trimmedPrompt)
        : trimmedPrompt;
      // Folder chips expand to `@path/` references (project-relative when inside
      // the chosen directory) folded onto the end of the prompt.
      const machine = machines.find((m) => m.machine_id === selectedMachineId) || null;
      const projectPath = toAbsolutePath(launchDirectory || undefined, machine?.home_dir);
      const folderText = pendingFolderRefs
        .map((p) => `@${folderPathToMention(p, projectPath)}`)
        .join(' ');
      // `#` references whose token survived editing ride below the prompt, as
      // in the chat input. A reference to the chip's own task is dropped: the
      // chip has already put that task on top.
      const refs = activeReferences(pendingRefs, trimmedPrompt).filter(
        (r) => !(r.kind === 'task' && r.id === selectedTask?.id),
      );
      // Text carried over by "Continue in new session" sits under the prompt,
      // as annotations do in the chat input.
      const typedPrompt = composeOutgoingMessage(
        appendAnnotations([composedPrompt, folderText].filter(Boolean).join(' '), handoffAnnotations),
        refs,
      );
      // The task this session is filed under is the chip's alone. A task the
      // prompt `#`-references is only noted (`recordReferences` below), as in
      // the chat input: naming a task is not starting work on it.
      const linkTaskId = selectedTask?.id ?? null;
      const referencedTasks = referencedTaskIds(refs);
      // A fork opens with the source transcript above whatever the user typed,
      // so the new agent reads the history first and the instruction last.
      const finalPrompt = forkContext
        ? [forkContext.text, typedPrompt].filter(Boolean).join('\n\n')
        : typedPrompt;
      const images = pendingImages;

      // With images attached the prompt can NOT ride along in the spawn
      // metadata: attachments upload against an agent_instance_id that doesn't
      // exist yet, so the prompt has to wait and travel with them as the first
      // chat message once the session is up (see below).
      // No images → unchanged: the prompt spawns with the session, and no
      // prompt at all starts the session with no initial message (the chat
      // shows "Session ready / Waiting for messages"); don't inject a "Hi".
      const metadata = toSpawnMetadata(
        sessionConfig,
        images.length > 0 ? undefined : finalPrompt || undefined,
      );

      const spawn = worktreeSpawn;

      const result = await getWsClient().callRpc(
        selectedMachineId,
        'spawn-session',
        {
          directory: spawn.directory,
          agent: sessionConfig.agent,
          metadata,
          // The server resolves the profile's instructions from this id — they
          // are deliberately never sent in `metadata`.
          ...(selectedProfileId ? { agent_profile_id: selectedProfileId } : {}),
          // A session for a task works on it like an assigned agent: the server
          // adds the task's working rules to its instructions.
          ...(linkTaskId ? { task_id: linkTaskId } : {}),
          ...(spawn.worktree ? { worktree: spawn.worktree } : {}),
        },
      );
      if (result.error) {
        trackSessionCreateFailed('spawn_error', {
          agent_type: sessionConfig.agent,
          ...readSpawnFailure(result),
        });
        setErrorMessage(String(result.error));
        setIsSubmitting(false);
        return;
      }
      persistSelection();
      clearPromptDraft(draftKey);
      // The worktree name is consumed by this spawn (it now exists as a branch).
      setNewWorktreeName('');
      // The forked history and carried-over text are consumed by this spawn.
      clearForkContext();
      setForkContext(null);
      clearAnnotationHandoff();
      setHandoffAnnotations([]);
      // The task is consumed by this spawn — forget it so the next visit starts
      // task-free (machine/directory/worktree intentionally persist as context).
      restoredTaskIdRef.current = '';
      savePersistedSelection({ lastTaskId: undefined });
      // Drop the previews now that the session is committed; the `File`s are
      // captured in `images` above, so they survive this reset for the upload.
      images.forEach((img) => URL.revokeObjectURL(img.previewUrl));
      setPendingImages([]);
      setPendingFolderRefs([]);
      setPendingRefs([]);

      // `source` deliberately omitted: the super property registered in
      // instrumentation-client.ts supplies it, and event properties OVERRIDE
      // super properties — so hardcoding 'web' here counted every desktop
      // session as a web one. Deleting it is the whole fix: identical value on
      // web, correct value on desktop, no new key, no query migration.
      posthog.capture('session_created', {
        agent_type: sessionConfig.agent,
        worktree: worktreeMode === 'new' ? 'new' : worktreeMode === 'existing' ? 'existing' : 'none',
        prewarmed: result.prewarmed === true,
      });
      if (typeof window !== 'undefined' &&
          localStorage.getItem('vicoa.hasCreatedFirstRemoteSession') !== '1') {
        localStorage.setItem('vicoa.hasCreatedFirstRemoteSession', '1');
        posthog.capture('first_remote_session_created', { agent_type: sessionConfig.agent });
      }

      const newInstanceId = String(result.agent_instance_id ?? '');
      // A prompt or images both mean a first message is on its way.
      markSessionHasPrompt(newInstanceId, !!finalPrompt || images.length > 0);
      // A fresh worktree may carry setup commands (committed vicoa.json). The
      // daemon runs them itself on a trusted repo and then omits
      // `setup_commands`; they're only present when the daemon did NOT run them
      // (untrusted → the session view confirms first; old daemon → it types them
      // into its terminal). Absent for non-worktree spawns.
      const worktreeSetup =
        result.worktree_setup && typeof result.worktree_setup === 'object'
          ? (result.worktree_setup as { worktree_path?: unknown })
          : null;
      const newWorktreePath =
        typeof worktreeSetup?.worktree_path === 'string'
          ? worktreeSetup.worktree_path
          : typeof result.worktree_path === 'string'
            ? result.worktree_path
            : '';
      markSessionSetupCommands(newInstanceId, {
        commands: Array.isArray(result.setup_commands)
          ? result.setup_commands.filter((c): c is string => typeof c === 'string')
          : [],
        teardownCommands: Array.isArray(result.teardown_commands)
          ? result.teardown_commands.filter((c): c is string => typeof c === 'string')
          : null,
        trusted: result.setup_trusted === true,
        sourceRepo: spawn.directory,
        // VICOA_* hook env resolved by the daemon; the session view exports it
        // before typing setup into the terminal (that shell doesn't inherit it).
        env:
          result.setup_env && typeof result.setup_env === 'object'
            ? Object.fromEntries(
                Object.entries(result.setup_env as Record<string, unknown>).filter(
                  (entry): entry is [string, string] => typeof entry[1] === 'string',
                ),
              )
            : {},
        daemonRuns: worktreeSetup !== null,
        worktreePath: newWorktreePath,
      });
      await getWsClient().waitForEntity('agent_instances', newInstanceId);

      // Link the run to its task (§8b): the row exists now (waitForEntity),
      // and the backend re-evaluates the status linkage on this PATCH, so an
      // already-ACTIVE session still moves the task to in_progress. Failure
      // here must not strand the session — worst case the task stays unlinked.
      if (linkTaskId && newInstanceId) {
        try {
          await api.updateAgentInstance(newInstanceId, { task_id: linkTaskId });
        } catch (error) {
          console.error('Failed to link the session to its task:', error);
        }
        // Advance the chosen sub-tasks in step with the parent (the link above
        // flips it to in_progress). Best-effort per child — a failed PATCH must
        // not strand the already-created session.
        if (selectedTask && subtasks.length > 0) {
          await Promise.all(
            subtasks.map((sub) =>
              api
                .updateTask(sub.id, { status: 'in_progress' })
                .catch((error) => console.error('Failed to advance sub-task status:', error)),
            ),
          );
        }
      }
      // The prompt's `#` tasks note the new session in their activity.
      // Fire-and-forget: like the link above, a failure must not strand the
      // session.
      if (referencedTasks.length > 0 && newInstanceId) {
        void api
          .recordReferences(newInstanceId, referencedTasks)
          .catch((error) => console.error('Failed to record referenced tasks:', error));
      }

      // Deferred upload: only now does an instance id exist to bind the images
      // to. The session is ALREADY created at this point, so nothing below may
      // strand the user — a partial failure sends whatever uploaded, a total
      // failure still sends the text, and we navigate either way.
      if (images.length > 0 && newInstanceId) {
        const uploaded = await Promise.all(
          images.map((img) => uploadImageAttachment(newInstanceId, img.file)),
        );
        // Order is preserved so the images arrive as the user arranged them.
        const attachmentIds = uploaded.filter((id): id is string => id !== null);
        const failedCount = images.length - attachmentIds.length;
        let problem: { title: string; options: ToastOptions } | null = failedCount > 0
          ? {
              title: `Couldn't upload ${failedCount} image${failedCount > 1 ? 's' : ''}`,
              options: { description: `The session started without ${failedCount > 1 ? 'them' : 'it'}.` },
            }
          : null;

        if (attachmentIds.length > 0 || finalPrompt) {
          try {
            // Empty content is valid when attachments ride along (matches the
            // chat input, which sends images with no text).
            await postInstanceMessage(newInstanceId, finalPrompt, attachmentIds);
          } catch (error) {
            console.error('Failed to send the first message:', error);
            markSessionHasPrompt(newInstanceId, false);
            problem = {
              title: "Couldn't send the first message",
              options: { description: 'The session started. Please resend it in the chat.' },
            };
          }
        } else {
          // Every upload failed and there was no text: nothing left to send, so
          // let the chat show its idle state rather than a loader that never ends.
          markSessionHasPrompt(newInstanceId, false);
        }
        if (problem) toast.error(problem.title, problem.options);
      }

      refreshData();
      // Only open the session if the user is still on the page they launched
      // from; if they moved on during the spawn, leave them where they are (the
      // session is already in the sidebar via refreshData).
      if (onStartedRef.current) onStartedRef.current(newInstanceId, startedIn);
      else {
        // Still on the page: what its side panel shows goes along, into the
        // folder the session started in (a new worktree's, now it exists).
        const carryInto =
          startedIn ??
          (newWorktreePath
            ? { machineId: selectedMachineId, cwd: newWorktreePath, homeDir: startMachine?.home_dir ?? null }
            : null);
        if (carryInto && shouldOpenCreatedSession(startPath, currentPathname())) {
          panelRef.current.carryTo(newInstanceId, carryInto);
        }
        openCreatedSession(router, startPath, `/dashboard/sessions/${newInstanceId}`);
      }
    } catch (error) {
      let message = 'Failed to start session. Please verify the daemon is running.';
      let reason: SessionCreateFailure = 'unknown';
      if (error instanceof RpcError) {
        if (error.code === 'no_handler') {
          message = 'That machine is offline. Make sure the Vicoa daemon is running.';
          reason = 'machine_offline';
        } else if (error.code === 'timeout') {
          message = "The daemon didn't respond in time. It may be busy — try again.";
          reason = 'daemon_timeout';
        } else if (error.code === 'target_disconnected') {
          message = 'The daemon disconnected before responding. Try again in a moment.';
          reason = 'daemon_disconnected';
        }
      }
      trackSessionCreateFailed(reason);
      setErrorMessage(message);
      setIsSubmitting(false);
    }
  }, [api, selectedMachineId, directory, sessionConfig, prompt, selectedTask, subtasks, pendingImages, pendingFolderRefs, pendingRefs, forkContext, handoffAnnotations, machines, isSubmitting, worktreeSpawn, worktreeMode, launchDirectory, selectedProfile, selectedProfileId, persistSelection, refreshData, router, draftKey]);

  // Insert the highlighted command into the prompt (vs. the chat input, which
  // sends immediately — starting a session is heavier, so we let the user
  // review before submitting).
  const insertSelectedCommand = useCallback(() => {
    const cmd = filteredCommands[selectedCommandIndex];
    if (!cmd) return;
    const { value: next, cursor } = applySlashCommandSelection(prompt, commandInsertText(cmd), currentCaret());
    setPrompt(next);
    savePromptDraft(next, draftKey);
    setShowSlashCommands(false);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) { el.focus({ preventScroll: true }); el.setSelectionRange(cursor, cursor); }
    });
  }, [filteredCommands, selectedCommandIndex, prompt, currentCaret]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (showSlashCommands && filteredCommands.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedCommandIndex((p) => (p < filteredCommands.length - 1 ? p + 1 : 0));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedCommandIndex((p) => (p > 0 ? p - 1 : filteredCommands.length - 1));
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        insertSelectedCommand();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setShowSlashCommands(false);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const isOnline = currentMachine ? isMachineOnline(currentMachine) : false;
  const machineHomeDir = (() => {
    if (!currentMachine) return undefined;
    if (typeof currentMachine.home_dir === 'string' && currentMachine.home_dir) {
      return currentMachine.home_dir;
    }
    const meta = currentMachine.metadata as Record<string, unknown> | null | undefined;
    return meta && typeof meta.home_dir === 'string' ? meta.home_dir : undefined;
  })();
  // The picker's list: projects linked to a folder on this machine, newest
  // activity first. The chip resolves `directory` to the project it falls
  // under (longest linked folder) and names it — `vicoa · apps/web` for a
  // subfolder, the folder's own name when no project claims it yet.
  const pickerProjects = useMemo(
    () => (selectedMachineId ? projectsOnMachine(projects, selectedMachineId) : []),
    [projects, selectedMachineId],
  );
  // The rest of the user's projects, under "Project not set up": picking
  // one asks where it lives on this machine first.
  const unlinkedProjects = useMemo(
    () => (selectedMachineId ? projectsNotOnMachine(projects, selectedMachineId) : []),
    [projects, selectedMachineId],
  );
  const directoryProject = useMemo(
    () => resolveProjectForDirectory(directory, selectedMachineId, projects, machineHomeDir),
    [directory, selectedMachineId, projects, machineHomeDir],
  );
  const directoryLabel = directoryChipLabel(directory, directoryProject);

  // Switching machines keeps the project the folder belongs to: its folder on
  // the new machine (with the same subfolder), or, not set up there yet, the
  // "Set project location" dialog, which switches once it is saved. With no
  // project, or to an offline machine it isn't on, the machine's own default
  // folder as before. Marks the (task, machine) pair as applied so the task
  // effect doesn't move the user off the machine they just picked.
  const switchMachine = (m: MachineSummary) => {
    if (m.machine_id === selectedMachineId) return;
    if (selectedTask) appliedTaskDirectoriesRef.current.add(`${selectedTask.id}:${m.machine_id}`);
    if (directoryProject) {
      const { project, subpath } = directoryProject;
      const link = project.directories.find((d) => d.machine_id === m.machine_id);
      if (link) {
        setSelectedMachineId(m.machine_id);
        setDirectory(joinSubpath(link.local_path, subpath));
        persistSelection({ machineId: m.machine_id });
        return;
      }
      if (isMachineOnline(m) && canLinkMyFolder(project)) {
        setLocationTarget({ project, machine: m });
        return;
      }
    }
    setSelectedMachineId(m.machine_id);
    setDirectory(initialDirectoryForMachine(m));
    persistSelection({ machineId: m.machine_id });
  };
  /**
   * The one reason the composer can't submit, in precedence order — recomputed
   * every render (incl. the liveness tick), so it clears the instant a daemon
   * connects and returns when the last one drops.
   *
   * `null` while the first machine fetch is in flight: showing "no machines" for
   * the second before the list arrives is what made the screen read as broken on
   * a slow start. Suppressed while a real error banner is showing, which is
   * strictly more specific.
   */
  const submitBlockedReason: SubmitBlockedReason | null = (() => {
    if (isLoadingMachines || errorMessage) return null;
    if (!api) return 'no_api';
    if (machines.length === 0 || !selectedMachineId) return 'no_machine';
    if (!isOnline) return 'machine_offline';
    if (!directory.trim()) return 'no_directory';
    if (selectedAgentMissing) return 'agent_not_installed';
    return null;
  })();
  submitBlockedRef.current = submitBlockedReason;
  const blockedMessage = submitBlockedReason && submitBlockedReason !== 'agent_not_installed'
    ? SUBMIT_BLOCKED_COPY[submitBlockedReason][isDesktop ? 'desktop' : 'web']
    : null;
  const canSubmit = !isSubmitting && !!api && !!selectedMachineId && !!directory.trim() && isOnline;

  // Start this session's agent while the user types its first message; the
  // spawn on send takes it over (lib/session-prewarm.ts). The params are the
  // spawn-session params handleSubmit sends, minus the prompt, so the daemon
  // can tell it is the same session. Re-run on every keystroke; the prewarmer
  // sends at most one request per window for unchanged params.
  const prewarmProfileBlocked =
    !!selectedProfile && !!agentProfileBlockedReason(selectedProfile, currentMachine ?? undefined);
  const hasPrewarmDraft = prompt.trim().length > 0 || pendingImages.length > 0;
  const prewarmMetadata = JSON.stringify(toSpawnMetadata(sessionConfig, undefined));
  useEffect(() => {
    if (
      !shouldPrewarm({
        machineSupports: machineSupportsPrewarm(currentMachine),
        worktreeMode,
        directory: worktreeSpawn.directory,
        hasDraft: hasPrewarmDraft,
        busy: !canSubmit || prewarmProfileBlocked,
      })
    ) {
      return;
    }
    getSessionPrewarmer().request(selectedMachineId, {
      directory: worktreeSpawn.directory,
      agent: sessionConfig.agent,
      metadata: JSON.parse(prewarmMetadata) as Record<string, unknown>,
      ...(selectedProfileId ? { agent_profile_id: selectedProfileId } : {}),
    });
  }, [
    prompt,
    currentMachine,
    sessionConfig.agent,
    worktreeMode,
    worktreeSpawn.directory,
    hasPrewarmDraft,
    canSubmit,
    prewarmProfileBlocked,
    selectedMachineId,
    prewarmMetadata,
    selectedProfileId,
  ]);

  // Live plan usage (rate-limit windows) for the selected machine, fetched from
  // its daemon when the page opens — so limits are visible before committing
  // to a session. Only for providers the daemon can read a credential for
  // (Claude, Codex, Copilot). A daemon that predates `fetch-provider-usage`
  // still answers the legacy Claude call; for the others it would only cost a
  // `no_handler` wait, so the indicator stays hidden there.
  const providerUsageFetch = useMemo(() => {
    const provider = sessionConfig.agent;
    if (!providerHasUsageFetcher(provider) || !selectedMachineId || !isOnline) return undefined;
    if (provider !== 'claude' && !machineSupportsProviderUsage(currentMachine)) return undefined;
    const machineId = selectedMachineId;
    return () => fetchProviderUsageWindows(machineId, provider);
  }, [sessionConfig.agent, selectedMachineId, isOnline, currentMachine]);

  // Current branch of the selected directory (worktree chip label). Best
  // effort: offline machine / not a repo / RPC error just keeps the fallback.
  const [currentBranch, setCurrentBranch] = useState<string | null>(null);
  // Whether that directory is a git repo — gates the worktree chip, since
  // worktrees are meaningless in a plain folder. `null` means unknown (offline
  // machine or a failed probe) and keeps the chip visible, so a transport
  // hiccup can't strip the option off a real repo. The previous answer is held
  // while a probe is in flight so the chip doesn't blink when moving between
  // two non-repo folders.
  const [isGitRepo, setIsGitRepo] = useState<boolean | null>(null);
  useEffect(() => {
    setCurrentBranch(null);
    const cwd = directory.trim();
    if (!selectedMachineId || !cwd || !isOnline) {
      setIsGitRepo(null);
      return;
    }
    let cancelled = false;
    rpcGitStatus(selectedMachineId, cwd)
      .then((status) => {
        if (cancelled) return;
        setCurrentBranch(status.branch);
        setIsGitRepo(true);
      })
      .catch((e) => {
        if (cancelled) return;
        setCurrentBranch(null);
        // Only the daemon's definitive `not_a_repo` hides the chip; any other
        // failure falls back to unknown.
        setIsGitRepo(e instanceof RpcError && e.code === 'not_a_repo' ? false : null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedMachineId, directory, isOnline]);

  // The repo behind `directory`, as the daemon sees it: main checkout + linked
  // worktrees. Fetched alongside git-status whenever the folder changes (the
  // worktree popover refetches on open for its own list). Only meaningful on
  // a daemon with worktree support; a plain folder or an old daemon leaves it
  // null and every consumer below degrades to today's behaviour.
  const worktreesSupported = !!currentMachine && machineSupportsWorktree(currentMachine);
  useEffect(() => {
    setRepoListing(null);
    const cwd = directory.trim();
    if (!selectedMachineId || !cwd || !isOnline || !worktreesSupported || isGitRepo === false) {
      return;
    }
    let cancelled = false;
    rpcGitWorktreeListWithMain(selectedMachineId, cwd)
      .then((listing) => {
        if (!cancelled) setRepoListing(listing);
      })
      .catch(() => {
        if (!cancelled) setRepoListing(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedMachineId, directory, isOnline, worktreesSupported, isGitRepo]);

  // Normalise a worktree path back to its project: when the folder the user
  // typed, dropped, or arrived with (an older sidebar link) is itself one of
  // the repo's linked worktrees, move the chip onto the repo's main checkout —
  // at the same subfolder — with that worktree selected. The folder chip is
  // the project; the checkout is the worktree chip's job. Arms the same
  // preselect the sidebar link uses, so the clear/restore effect applies the
  // worktree once the new directory lands instead of resetting it.
  useEffect(() => {
    if (!repoListing?.mainPath) return;
    const cwd = directory.trim();
    if (!cwd) return;
    const main = repoListing.mainPath;
    if (relativeSubpath(cwd, main, machineHomeDir) !== null) return; // inside the repo: fine
    const worktree = repoListing.worktrees.find(
      (w) => relativeSubpath(cwd, w.path, machineHomeDir) !== null,
    );
    if (!worktree) return;
    const subpath = relativeSubpath(cwd, worktree.path, machineHomeDir) ?? '';
    const root = repoListing.mainDisplayPath ?? main;
    const target = joinSubpath(root, subpath);
    pendingWorktreeRef.current = {
      directory: target,
      path: worktree.path,
      branch: worktree.branch,
    };
    setDirectory(target);
  }, [repoListing, directory, machineHomeDir]);

  // A remembered or linked worktree that git no longer lists (removed since
  // the last visit) is dropped silently rather than left as a dangling chip.
  useEffect(() => {
    if (!repoListing || worktreeMode !== 'existing' || !selectedWorktreePath) return;
    const stillThere = repoListing.worktrees.some(
      (w) =>
        !w.prunable &&
        canonicalPath(w.path, machineHomeDir) === canonicalPath(selectedWorktreePath, machineHomeDir),
    );
    if (stillThere) return;
    setWorktreeMode('none');
    setSelectedWorktreePath(null);
    setSelectedWorktreeBranch(null);
  }, [repoListing, worktreeMode, selectedWorktreePath, machineHomeDir]);

  const modelEntries = activeAgentDef?.models?.length ? pickerModels(activeAgentDef, sessionConfig.model) : null;
  // Catalog agents (static + the machine's cached extras synthesized into
  // `effectiveCatalog`), plus any the selected machine reports that neither
  // knows. Those are user-defined providers from that machine's
  // ~/.vicoa/config.json that have never been probed or run — the catalog
  // compiled into this build cannot list them, and waiting for a client
  // release before they are selectable would defeat the whole point of
  // letting a user add an agent by editing a file.
  const machineAgentLabels = readAgentLabels(currentMachine);
  const machineAvailableAgents = readAvailableAgents(currentMachine ?? { metadata: null });
  const staticAgentIds = new Set(catalog.agents.map((a) => a.id));
  const agentEntries = [
    ...effectiveCatalog.agents
      // A synthesized (cache-sourced) entry is only real while the machine still
      // advertises the provider; a removed config entry must not linger.
      .filter((a) => staticAgentIds.has(a.id) || !machineAvailableAgents || a.id in machineAvailableAgents)
      .map((a) => ({ id: a.id, label: agentPickerLabel(a.id, a.label) })),
    ...Object.keys(machineAvailableAgents ?? {})
      .filter((id) => !effectiveCatalog.agents.some((a) => a.id === id))
      .sort()
      .map((id) => ({ id, label: machineAgentLabels[id] || customAgentLabel(id) })),
  ];
  const { installed: installedAgentEntries, missing: missingAgentEntries } = splitByInstalled(
    agentEntries,
    machineAvailability,
  );
  const noAgentInstalled = machineAvailability.known && installedAgentEntries.length === 0;
  const fallbackAgentId = firstInstalledAgent(agentEntries.map((a) => a.id), machineAvailability);
  const activeAgentLabel = agentEntries.find((a) => a.id === activeAgent)?.label ?? activeAgent;
  const fallbackAgentLabel = agentEntries.find((a) => a.id === fallbackAgentId)?.label ?? null;
  const machineName = currentMachine ? getDisplayName(currentMachine) : 'this machine';

  // Start on an agent the machine has. A remembered one it lacks is swapped
  // for the first it has, without saving, so the remembered choice comes back
  // on a machine that has it. The user's own pick this visit is left alone:
  // the notice above the composer offers the swap instead.
  useEffect(() => {
    if (agentPickedRef.current || selectedProfileId || !selectedAgentMissing || !fallbackAgentId) return;
    setActiveAgent(fallbackAgentId);
  }, [selectedProfileId, selectedAgentMissing, fallbackAgentId]);

  // Installing lives in Settings → Providers, not in the composer. The one
  // exception is a machine with no agent at all: nothing here can run, so the
  // page says how to get one in place of its heading.
  const showInstallPanel = noAgentInstalled;

  // Re-check the machine after an install: the daemon probes again and the
  // answer replaces the one it reported at start-up.
  const [refreshingAgents, setRefreshingAgents] = useState(false);
  const canRefreshAgents = !!currentMachine && isOnline && machineSupportsAgentScan(currentMachine);
  const refreshAgents = useCallback(async () => {
    const machineId = selectedMachineId;
    if (!machineId) return;
    setRefreshingAgents(true);
    try {
      const fresh = await rpcScanAgents(machineId);
      setMachines((prev) =>
        prev.map((m) =>
          m.machine_id === machineId ? { ...m, metadata: { ...(m.metadata ?? {}), available_agents: fresh } } : m,
        ),
      );
    } catch {
      toast.error("Couldn't check for agents", {
        description: 'Make sure Vicoa is running on that computer, then try again.',
      });
    } finally {
      setRefreshingAgents(false);
    }
  }, [selectedMachineId]);

  // Drag-drop is offered only while a session can actually be started (a
  // machine picked, online, a working directory set) — same gate as the "Add
  // files" affordance — so a drop never lands where it can't be sent.
  const isFileDrag = (e: React.DragEvent) =>
    Array.from(e.dataTransfer?.types ?? []).includes('Files');
  const handleDropDragEnter = (e: React.DragEvent) => {
    if (!canSubmit || !isFileDrag(e)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDropTarget(true);
  };
  const handleDropDragOver = (e: React.DragEvent) => {
    if (!canSubmit || !isFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const handleDropDragLeave = (e: React.DragEvent) => {
    if (!canSubmit || !isFileDrag(e)) return;
    dragDepthRef.current -= 1;
    if (dragDepthRef.current <= 0) {
      dragDepthRef.current = 0;
      setIsDropTarget(false);
    }
  };
  const handleDropFiles = (e: React.DragEvent) => {
    if (!canSubmit || !isFileDrag(e)) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDropTarget(false);
    // Snapshots the transfer synchronously, then resolves across awaits.
    void collectComposerDrop(e.dataTransfer).then(({ files, folderPaths }) => {
      if (folderPaths.length > 0) addDroppedFolderRefs(folderPaths);
      if (files.length > 0) addPickedFiles(files);
    });
  };

  return (
    <div className="h-full flex">
      <div
        className="relative h-full flex-1 flex flex-col min-w-0"
        onPointerDownCapture={panel.focusComposer}
        onFocusCapture={panel.focusComposer}
        onDragEnter={handleDropDragEnter}
        onDragOver={handleDropDragOver}
        onDragLeave={handleDropDragLeave}
        onDrop={handleDropFiles}
      >
      {isDropTarget && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-background/70 backdrop-blur-[1px]">
          <div className="flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-primary/60 bg-background/80 px-8 py-6 text-center shadow-lg">
            <FolderPlus className="h-7 w-7 text-primary" />
            <span className="text-sm font-medium text-foreground">Drop to attach</span>
          </div>
        </div>
      )}
      {/* Header. On desktop this is the window's top strip: a drag region that
          hosts the collapsed-sidebar lead (brand + expand — clears the macOS
          traffic lights when the sidebar is hidden) and reserves the Windows
          controls when the right panel is closed. Interactive children opt out
          with NO_DRAG. */}
      {/* In a workspace tab, the tab strip is the header. */}
      {!embedded && (
        <div style={DRAG_REGION} className="flex items-center justify-between pl-2 xl:pl-6 pr-2 py-2 flex-shrink-0">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <DesktopCollapsedLead />
            <h1 className="text-sm font-normal font-mono text-muted-foreground">New Session</h1>
          </div>
          <div style={NO_DRAG} className="flex items-center gap-0.5">
            {/* Shown, the panel's own strip has its button. */}
            {panel.offered && !panel.shown && <SidePanelButton shown={false} onToggle={panel.toggle} />}
            {!panel.shown && <DesktopWindowControlsSpacer />}
          </div>
        </div>
      )}

      {/* Main area: just the hero, centered. Banners live down in the composer,
          next to the controls they are about. */}
      <div className="flex-1 min-h-0 overflow-y-auto p-6 pb-32 [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:bg-border [&::-webkit-scrollbar-thumb]:rounded-full dark:[&::-webkit-scrollbar-thumb]:bg-muted-foreground/20">
        <div className="max-w-4xl mx-auto flex min-h-full flex-col">
          <div className="flex flex-1 flex-col items-center justify-center gap-6 px-6">
            <Image
              src="/images/vicoa-light.webp"
              alt=""
              aria-hidden
              width={0}
              height={0}
              sizes="100vw"
              className="h-12 w-auto opacity-90"
            />
            {/* With no agent on the machine there is nothing to build with yet:
                the install panel takes the heading's place. */}
            {!noAgentInstalled && (
              <h1 className="text-center font-mono text-2xl font-light text-foreground">
                What should we build
                {directory.trim() ? (
                  <>
                    {' '}in{' '}
                    <span className="underline decoration-muted-foreground/50 decoration-dotted underline-offset-8">
                      {directory.replace(/\/+$/, '').split('/').pop() || directory}
                    </span>
                  </>
                ) : null}
                ?
              </h1>
            )}
            {showInstallPanel && (
              <InstallAgentPanel
                title="No AI agent detected yet"
                description="Install one to start a session. Pick the one that matches a plan you already have."
                agents={missingAgentEntries}
                os={installOsForPlatform(currentMachine?.platform)}
                selectedId={installPick}
                onSelect={(agentId) => (agentId ? switchAgent(agentId) : setInstallPick(null))}
                onRefresh={canRefreshAgents ? refreshAgents : null}
                refreshing={refreshingAgents}
              />
            )}
          </div>
        </div>
      </div>

      {/* Chat-style input pinned to bottom */}
      <div className="flex-shrink-0 p-4">
        <div className="max-w-4xl mx-auto">
          {/* Why the composer can't submit, immediately above the machine chip it
              is usually about. It used to sit at the top of the scrolling pane,
              a full viewport away from the control it explains — on a short
              window the composer looked dead with the reason off-screen. */}
          {(errorMessage || blockedMessage) && (
            <div className="mb-3 space-y-2">
              {errorMessage && (
                <div className="bg-destructive/10 text-destructive text-sm px-3 py-2 rounded-lg font-mono">
                  {errorMessage}
                </div>
              )}
              {blockedMessage && (
                <div
                  className={
                    submitBlockedReason === 'machine_offline'
                      ? 'bg-orange-500/10 text-orange-600 dark:text-orange-500 text-sm px-3 py-2 rounded-lg font-mono'
                      : 'bg-muted text-muted-foreground text-sm px-3 py-2 rounded-lg font-mono'
                  }
                >
                  {blockedMessage}
                </div>
              )}
            </div>
          )}
          {/* The agent came from a fork link or a preset and this machine
              lacks it (and has another): say so where the send button is,
              with the two ways forward. Setting it up happens in Providers;
              with none installed the panel under the hero says it instead. */}
          {selectedAgentMissing && !noAgentInstalled && (
            <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-muted px-3 py-2 font-mono text-sm">
              <AgentTypeIcon agentTypeName={activeAgent} size={14} whiteForOpenAI />
              <span className="min-w-0 flex-1 text-muted-foreground">
                {activeAgentLabel} isn&apos;t installed on {machineName}.
              </span>
              {fallbackAgentId && fallbackAgentLabel && (
                <button
                  type="button"
                  onClick={() => switchAgent(fallbackAgentId)}
                  className="cursor-pointer text-xs text-muted-foreground transition-colors hover:text-foreground"
                >
                  Use {fallbackAgentLabel} instead
                </button>
              )}
              <button
                type="button"
                onClick={() => router.push(providerSetupHref(activeAgent, selectedMachineId))}
                className="cursor-pointer text-xs text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
              >
                Set it up in Settings
              </button>
            </div>
          )}
          {/* Setup chips: machine · working dir · worktree (when supported) */}
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild disabled={isLoadingMachines || !api || machines.length === 0}>
                <button type="button" title="Machine" className={SETUP_CHIP_CLASS}>
                  <Monitor className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
                  {isLoadingMachines ? (
                    <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
                  ) : currentMachine ? (
                    <>
                      <span className="max-w-32 truncate">{getDisplayName(currentMachine)}</span>
                      <Circle
                        className={`h-1.5 w-1.5 flex-shrink-0 ${isOnline ? 'fill-green-500 text-green-500' : 'fill-muted-foreground/30 text-muted-foreground/30'}`}
                        strokeWidth={0}
                      />
                    </>
                  ) : (
                    <span className="text-muted-foreground">No machines</span>
                  )}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" side="top" className="w-72 font-mono">
                {machines.map((m) => {
                  const online = isMachineOnline(m);
                  const isCurrentlySelected = m.machine_id === selectedMachineId;
                  return (
                    <DropdownMenuItem
                      key={m.machine_id}
                      onClick={() => switchMachine(m)}
                      className="flex items-center gap-2 px-3 py-1.5 text-xs cursor-pointer"
                    >
                      <span className={`inline-block h-1.5 w-1.5 flex-shrink-0 rounded-full ${online ? 'bg-green-500' : 'bg-muted-foreground/30'}`} />
                      <span className={`flex-1 truncate ${!online ? 'text-muted-foreground' : ''}`}>{getDisplayName(m)}</span>
                      {isCurrentlySelected && <Check className="h-3.5 w-3.5 ml-auto flex-shrink-0" />}
                    </DropdownMenuItem>
                  );
                })}
                <DropdownMenuItem
                  disabled={isLoadingMachines || !api}
                  onSelect={(event) => {
                    event.preventDefault();
                    loadMachines();
                  }}
                  className="flex items-center gap-2 px-3 py-1.5 text-xs cursor-pointer text-muted-foreground"
                >
                  {isLoadingMachines ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                  Refresh machines
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <DirectoryPickerPopover
              value={directory}
              onChange={setDirectory}
              machineId={selectedMachineId}
              projects={pickerProjects}
              selectedProjectId={directoryProject?.project.id ?? null}
              unlinkedProjects={unlinkedProjects}
              machineName={currentMachine ? getDisplayName(currentMachine) : undefined}
              onSetLocation={(project) => {
                if (currentMachine) setLocationTarget({ project, machine: currentMachine });
              }}
              disabled={!api || machines.length === 0 || !isOnline}
            >
              <button
                type="button"
                title={directory.trim() || 'Project folder'}
                className={SETUP_CHIP_CLASS}
                disabled={!api || machines.length === 0 || !isOnline}
              >
                {directoryProject ? (
                  <ProjectIcon project={directoryProject.project} className="size-3.5" />
                ) : (
                  <Folder className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
                )}
                <span className={`max-w-44 truncate ${directory.trim() ? '' : 'text-muted-foreground/60'}`}>
                  {directoryLabel || 'Choose folder'}
                </span>
              </button>
            </DirectoryPickerPopover>

            {currentMachine && machineSupportsWorktree(currentMachine) && isGitRepo !== false && (
              <WorktreePickerPopover
                machineId={selectedMachineId}
                cwd={directory}
                mode={worktreeMode}
                selectedPath={selectedWorktreePath}
                nameSupported={machineSupportsWorktreeName(currentMachine)}
                newName={newWorktreeName}
                onSelect={(m, path, branch, name) => {
                  setWorktreeMode(m);
                  setSelectedWorktreePath(path);
                  setSelectedWorktreeBranch(branch || null);
                  setNewWorktreeName(m === 'new' ? (name ?? '') : '');
                }}
                side="top"
                disabled={!api || !isOnline || !directory.trim()}
              >
                <button
                  type="button"
                  title="Worktree"
                  className={SETUP_CHIP_CLASS}
                  disabled={!api || !isOnline || !directory.trim()}
                >
                  <GitBranch className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
                  <span className="max-w-36 truncate">
                    {worktreeMode === 'none'
                      ? (currentBranch ?? 'Current branch')
                      : worktreeMode === 'new'
                        ? (newWorktreeName ? `New: ${newWorktreeName}` : 'New worktree')
                        : (selectedWorktreeBranch
                            ?? selectedWorktreePath?.split('/').filter(Boolean).pop()
                            ?? 'Worktree')}
                  </span>
                </button>
              </WorktreePickerPopover>
            )}

            <TaskPickerPopover
              selectedTask={selectedTask}
              onSelect={handleTaskChange}
              disabled={!api}
            >
              <button
                type="button"
                title={selectedTask ? selectedTask.title : 'Seed this session from a task'}
                className={SETUP_CHIP_CLASS}
                disabled={!api}
              >
                <ListTodo className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
                <span className={`max-w-36 truncate ${selectedTask ? '' : 'text-muted-foreground/60'}`}>
                  {selectedTask ? selectedTask.title : 'Choose task'}
                </span>
                {selectedTask && (
                  <X
                    className="h-3 w-3 flex-shrink-0 text-muted-foreground hover:text-foreground"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleTaskChange(null);
                    }}
                  />
                )}
              </button>
            </TaskPickerPopover>
          </div>

          <div ref={promptContainerRef} className="w-full bg-composer border border-border/50 rounded-3xl px-4 py-3 relative font-mono flex gap-3 shadow-sm">
            {/* Slash command suggestions */}
            {showSlashCommands && (
              <SlashCommandSuggestions
                commands={filteredCommands}
                selectedIndex={selectedCommandIndex}
                listRef={commandListRef}
                onSelect={(cmd) => {
                  const { value: next, cursor } = applySlashCommandSelection(prompt, commandInsertText(cmd), currentCaret());
                  setPrompt(next);
                  savePromptDraft(next, draftKey);
                  setShowSlashCommands(false);
                  requestAnimationFrame(() => {
                    const el = textareaRef.current;
                    if (el) { el.focus({ preventScroll: true }); el.setSelectionRange(cursor, cursor); }
                  });
                }}
                onHover={setSelectedCommandIndex}
              />
            )}
            <div className="flex-1 min-w-0">
              {/* Rejected-pick notice (too large / too many) */}
              {attachmentError && (
                <div className="mb-2 text-[11px] text-destructive">{attachmentError}</div>
              )}

              {/* Pending attachments — previews only; these upload after the
                  session exists (see handleSubmit). Folder chips reference a
                  path and fold into the prompt on submit. */}
              {(pendingImages.length > 0 || pendingFolderRefs.length > 0 || !!forkContext || handoffAnnotations.length > 0) && (
                <div className="flex items-center gap-2 mb-2 flex-wrap">
                  {handoffAnnotations.length > 0 && (
                    <AnnotationsChip
                      annotations={handoffAnnotations}
                      onUpdateComment={updateHandoffComment}
                      onRemove={removeHandoffAnnotation}
                      onClear={clearHandoffAnnotations}
                    />
                  )}
                  {forkContext && (
                    <ForkContextChip
                      title={forkContext.sourceTitle}
                      messageCount={forkContext.messageCount}
                      omittedCount={forkContext.omittedCount}
                      onRemove={removeForkContext}
                    />
                  )}
                  {pendingFolderRefs.map((path) => (
                    <FolderRefChip key={path} path={path} onRemove={() => removeFolderRef(path)} />
                  ))}
                  {pendingImages.map((image) => (
                    <div key={image.key} className="relative">
                      {image.isImage ? (
                        <span className="block rounded-lg overflow-hidden" title={image.file.name}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={image.previewUrl}
                            alt={image.file.name}
                            className="w-14 h-14 object-cover"
                          />
                        </span>
                      ) : (
                        <span
                          className="flex items-center gap-2 h-14 w-40 px-3 rounded-lg border border-border bg-muted-foreground/5"
                          title={image.file.name}
                        >
                          <FileIcon className="w-4 h-4 flex-shrink-0 text-muted-foreground" />
                          <span className="flex min-w-0 flex-col text-left">
                            <span className="truncate text-[11px] font-medium">{image.file.name}</span>
                            <span className="text-[10px] text-muted-foreground">{formatFileSize(image.file.size)}</span>
                          </span>
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => removeImage(image.key)}
                        className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-background border border-border flex items-center justify-center hover:bg-accent"
                        title="Remove attachment"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Hidden file picker for the "Add files" action (all types; the
                  backend enforces the blocklist and size cap) */}
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => handleFilesSelected(e.target.files)}
              />

              <div className="group/newprompt relative flex items-center gap-2 w-full mb-0.5">
                {/* Right-aligned placeholder-side hint; gone once typing. On
                    desktop it advertises the focus shortcut while unfocused,
                    then swaps to the send hint once the field has focus. */}
                {!prompt && (
                  <span className="pointer-events-none absolute right-2 top-[18px] -translate-y-1/2 font-mono text-xs text-muted-foreground/40">
                    {showFocusHint ? (
                      <>
                        <span className="group-focus-within/newprompt:hidden">{comboInline(getShortcutCombo('focus-chat'))} to focus</span>
                        <span className="hidden group-focus-within/newprompt:inline">⏎ start · ⇧⏎ new line</span>
                      </>
                    ) : (
                      '⏎ start · ⇧⏎ new line'
                    )}
                  </span>
                )}
                <MentionTextarea
                  ref={textareaRef}
                  value={prompt}
                  onChange={handlePromptChange}
                  projectPath={toAbsolutePath(launchDirectory || undefined, currentMachine?.home_dir)}
                  machineId={isOnline ? (currentMachine?.machine_id ?? null) : null}
                  machine={currentMachine}
                  mentionsEnabled={!!directory.trim() && isOnline}
                  openMentionSignal={mentionSignal}
                  referencesEnabled={!!api}
                  onReferencePick={handleReferencePick}
                  openReferenceSignal={referenceSignal}
                  onMentionOpenChange={(open) => { if (open) setShowSlashCommands(false); }}
                  onKeyDown={handleKeyDown}
                  onPaste={handlePaste}
                  placeholder="Type messages, @files, #sessions or tasks, /skills or commands"
                  rows={1}
                  disabled={isSubmitting}
                  className="w-full bg-transparent border-0 py-2 px-2 text-sm resize-none focus:outline-none focus:ring-0 disabled:cursor-not-allowed disabled:opacity-50 leading-5 placeholder:text-muted-foreground/30"
                  style={{
                    height: '36px',
                    minHeight: '36px',
                    maxHeight: '128px',
                    overflowY: prompt && textareaRef.current && textareaRef.current.scrollHeight > 128 ? 'auto' : 'hidden',
                    scrollbarWidth: 'thin',
                    scrollbarColor: 'hsl(var(--border)) transparent',
                  }}
                />
              </div>

              <div className="flex items-center justify-between w-full">
                <div className="flex items-center gap-1.5 text-xs font-mono text-muted-foreground flex-1 min-w-0 mr-2">
                  <AddToChatMenu
                    onAddFiles={handleAddFiles}
                    onAddFolder={getDesktopShellBridge() && !!directory.trim() && isOnline ? handleInsertFolder : undefined}
                    onMentionFiles={handleInsertMention}
                    onReference={api ? handleInsertReference : undefined}
                    onCommands={handleInsertSlash}
                    hasSkills={hasSkills}
                    disabled={isSubmitting || !canSubmit}
                  />
                  {/* Agent config chips — same pattern as the chat page. */}
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <ChipDropdown
                      title="Agent"
                      contentClassName="w-52"
                      chip={
                        selectedProfile ? (
                          <>
                            <PrincipalAvatar
                              principal={agentPrincipal(selectedProfile)}
                              size="xs"
                              plain
                            />
                            <span className="min-w-0 truncate">{selectedProfile.name}</span>
                          </>
                        ) : (
                          <>
                            <AgentTypeIcon agentTypeName={sessionConfig.agent} size={12} whiteForOpenAI />
                            <span className="min-w-0 truncate">
                              {agentEntries.find((a) => a.id === sessionConfig.agent)?.label ?? sessionConfig.agent}
                            </span>
                            {selectedAgentMissing && (
                              <span
                                title="Not installed on this machine"
                                className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-amber-500"
                              />
                            )}
                          </>
                        )
                      }
                    >
                      {(close) => (
                        <>
                          {/* Saved presets first, then the raw providers. */}
                          <SavedAgentItems
                            profiles={agentProfiles}
                            teams={teams}
                            selectedId={selectedProfileId}
                            machine={currentMachine}
                            onPick={(profile) => { applyAgentProfile(profile); close(); }}
                          />
                          {installedAgentEntries.map((a) => (
                            <TickItem
                              key={a.id}
                              label={a.label}
                              leading={<AgentTypeIcon agentTypeName={a.id} size={12} whiteForOpenAI />}
                              isSelected={!selectedProfileId && a.id === sessionConfig.agent}
                              isPending={false}
                              onClick={() => { switchAgent(a.id); close(); }}
                            />
                          ))}
                          {/* Agents the machine lacks stay listed, after the
                              ones it has, so the range Vicoa supports is in
                              view; picking one opens its setup in Providers. */}
                          {missingAgentEntries.length > 0 && (
                            <>
                              {installedAgentEntries.length > 0 && <div className="my-1 h-px bg-border" />}
                              <div className="px-3 pb-1 pt-1.5 text-[11px] text-muted-foreground/60">
                                Not installed
                              </div>
                              {missingAgentEntries.map((a) => (
                                <TickItem
                                  key={a.id}
                                  label={a.label}
                                  leading={<AgentTypeIcon agentTypeName={a.id} size={12} whiteForOpenAI />}
                                  isSelected={!selectedProfileId && a.id === sessionConfig.agent}
                                  isPending={false}
                                  muted
                                  trailing={<ChevronRight className="h-3 w-3" />}
                                  onClick={() => { close(); router.push(providerSetupHref(a.id, selectedMachineId)); }}
                                />
                              ))}
                            </>
                          )}
                        </>
                      )}
                    </ChipDropdown>
                    {modelEntries && modelEntries.length > 0 && (
                      <ChipDropdown
                        title="Model"
                        contentClassName={modelListWidthClass(modelEntries)}
                        chip={
                          <span className="min-w-0 truncate">
                            {modelEntries.find((m) => m.id === sessionConfig.model)?.label ?? sessionConfig.model ?? 'Model'}
                          </span>
                        }
                      >
                        {(close) => (
                          <ModelListItems
                            models={modelEntries}
                            currentModel={sessionConfig.model}
                            onPick={(id) => { updateField({ model: id }); close(); }}
                          />
                        )}
                      </ChipDropdown>
                    )}
                    {visibleEfforts.length > 0 && (
                      <ChipDropdown
                        title="Effort"
                        contentClassName="w-44"
                        chip={
                          <span className="min-w-0 truncate">
                            {visibleEfforts.find((e) => e.id === (sessionConfig[activeEffortField] ?? ''))?.label ?? 'Effort'}
                          </span>
                        }
                      >
                        {(close) =>
                          visibleEfforts.map((e) => (
                            <TickItem
                              key={e.id || 'default'}
                              label={e.label}
                              isSelected={e.id === (sessionConfig[activeEffortField] ?? '')}
                              isPending={false}
                              onClick={() => { updateField({ [activeEffortField]: e.id || undefined }); close(); }}
                            />
                          ))
                        }
                      </ChipDropdown>
                    )}
                    {familyEfforts.length > 0 && (
                      <ChipDropdown
                        title="Effort"
                        contentClassName="w-44"
                        chip={
                          <span className="min-w-0 truncate">
                            {familyEfforts.find((e) => e.modelId === sessionConfig.model)?.label ?? 'Effort'}
                          </span>
                        }
                      >
                        {(close) =>
                          familyEfforts.map((e) => (
                            <TickItem
                              key={e.modelId}
                              label={e.label}
                              isSelected={e.modelId === sessionConfig.model}
                              isPending={false}
                              onClick={() => { updateField({ model: e.modelId }); close(); }}
                            />
                          ))
                        }
                      </ChipDropdown>
                    )}
                    {visiblePermission.length > 0 && (
                      <ChipDropdown
                        title="Permission mode"
                        contentClassName={PERMISSION_LIST_WIDTH_CLASS}
                        chip={
                          <>
                            <ModeIcon value={sessionConfig.permission_mode ?? 'default'} className="h-3.5 w-3.5 flex-shrink-0" />
                            <span className="min-w-0 truncate">
                              {visiblePermission.find((p) => p.id === sessionConfig.permission_mode)?.label ?? 'Permission'}
                            </span>
                          </>
                        }
                      >
                        {(close) =>
                          visiblePermission.map((p) => (
                            <TickItem
                              key={p.id}
                              label={p.label}
                              leading={<ModeIcon value={p.id} className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />}
                              isSelected={p.id === sessionConfig.permission_mode}
                              isPending={false}
                              onClick={() => { updateField({ permission_mode: p.id }); close(); }}
                            />
                          ))
                        }
                      </ChipDropdown>
                    )}
                    {visibleModes.length > 0 && (
                      <ChipDropdown
                        title="Mode"
                        contentClassName="w-44"
                        chip={
                          <>
                            <ModeIcon value={sessionConfig.opencode_mode ?? 'build'} className="h-3.5 w-3.5 flex-shrink-0" />
                            <span className="min-w-0 truncate">
                              {visibleModes.find((m) => m.id === sessionConfig.opencode_mode)?.label ?? 'Mode'}
                            </span>
                          </>
                        }
                      >
                        {(close) =>
                          visibleModes.map((m) => (
                            <TickItem
                              key={m.id}
                              label={m.label}
                              leading={<ModeIcon value={m.id} className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />}
                              isSelected={m.id === sessionConfig.opencode_mode}
                              isPending={false}
                              onClick={() => { updateField({ opencode_mode: m.id }); close(); }}
                            />
                          ))
                        }
                      </ChipDropdown>
                    )}
                  </div>
                  {/* Account limits (Session/Weekly, premium requests, …)
                      fetched from the selected machine's daemon on page load.
                      Self-hides until data arrives (and entirely for agents
                      with no fetcher or offline machines). Keyed by machine +
                      agent so switching either resets the fetched snapshot. */}
                  {providerUsageFetch && (
                    <ChatUsageIndicator
                      key={`${selectedMachineId}:${sessionConfig.agent}`}
                      usage={null}
                      fetchLimits={providerUsageFetch}
                      fetchOnMount
                    />
                  )}
                </div>
                <Button
                  type="button"
                  size="icon"
                  onClick={handleSubmit}
                  disabled={isSubmitting}
                  aria-disabled={!canSubmit}
                  className={`shrink-0 rounded-full w-7 h-7 p-0 border-0 focus:outline-none focus:ring-0 focus-visible:ring-0 focus-visible:border-transparent focus-visible:outline-none ${
                    canSubmit && !selectedAgentMissing ? '' : 'opacity-50'
                  }`}
                >
                  {isSubmitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowUp className="h-3.5 w-3.5" />}
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
      </div>
      {panel.ready && (
        <NewSessionPanel
          panel={panel}
          projectId={directoryProject?.project.id ?? null}
          machineOnline={currentMachine !== null && isMachineOnline(currentMachine)}
        />
      )}
      <SetProjectLocationDialog
        target={locationTarget}
        machines={machines}
        onClose={() => setLocationTarget(null)}
        onLinked={(_project, path) => {
          // Set up from the machine menu, the dialog was for the machine
          // being switched to: switch now that it has the folder.
          const machineId = locationTarget?.machine.machine_id;
          setLocationTarget(null);
          if (machineId && machineId !== selectedMachineId) {
            setSelectedMachineId(machineId);
            persistSelection({ machineId });
          }
          setDirectory(path);
        }}
        onUseMachine={(machineId, path) => {
          setLocationTarget(null);
          setSelectedMachineId(machineId);
          setDirectory(path);
          persistSelection({ machineId });
        }}
      />
    </div>
  );
}

export function NewSessionView({ embed }: { embed?: NewSessionEmbed }) {
  // useSearchParams needs a Suspense boundary during prerender. The fallback is
  // a VISIBLE loader, not an empty div: on the desktop app this route is the
  // landing page after sign-in/paywall, and an empty fallback is indistinguishable
  // from the "blank main page" bug — a spinner tells a stuck user (and us) that
  // the segment is still resolving rather than dead.
  return (
    <Suspense
      fallback={
        <div className="flex h-full flex-col items-center justify-center bg-background">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      }
    >
      <NewSessionContent embed={embed} />
    </Suspense>
  );
}
