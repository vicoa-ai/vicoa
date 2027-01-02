'use client';

import { useState, useEffect, useRef, useCallback, useMemo, type CSSProperties } from 'react';
import { useRouter } from 'next/navigation';
import { createPortal } from 'react-dom';
import { Virtuoso, type ItemProps, type VirtuosoHandle } from 'react-virtuoso';
import { SessionParticipants } from '@/components/dashboard/session-participants';
import { isFromSomeoneElse, messageAuthorResolver, transcriptBylines } from '@/lib/session-people';
import { useCurrentUserId } from '@/lib/hooks/use-current-user-id';
import { X, Share } from 'lucide-react';
import { NO_DRAG } from '@/lib/app-region';
import { attachSelectionDragFix } from '@/lib/selection-drag-fix';
import { attachSelectionDragTrace, selectionTraceEnabled } from '@/lib/selection-drag-trace';
import { isDesktopLocal } from '@/lib/runtime-config';
import { newestBesidesSessionMessages, sessionMessageLine, sessionMessageOf } from '@/lib/session-messages';
import { trackFirstMessageSent } from '@/lib/desktop-telemetry';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { AgentInstanceDetail, MessageResponse, SessionInstanceMetadata } from '@/lib/backend-api';
import { getInstanceDetail, postInstanceMessage } from '@/lib/agent-instance-api';
import { recordLoadFailure, shouldShowLoadFailure, type LoadFailure } from '@/lib/load-failure';
import { uploadAgain, type ChatUploadedAttachment } from '@/lib/attachment-upload';
import { getMessageStore } from '@/lib/message-store';
import { isAwaitingFirstReply, resumeForSentMessage } from '@/lib/first-send';
import { useMessageStoreEntry } from '@/lib/hooks/use-message-store-entry';
import { useScheduledRetry } from '@/lib/hooks/use-retrying-load';
import { agentChanged, useMessageStream, type MessageDelivery } from '@/lib/hooks/use-ws-stream';
import { getWsClient, type InstanceBody, type UpdatePayload } from '@/lib/ws-client';
import { extractMessageOptions, formatTaskNotifications } from '@/components/ui/message-markdown-utils';
import { cn } from '@/lib/utils';
import { useRevealClass } from '@/lib/hooks/use-reveal-class';
import { WorktreeSetupBadge } from '@/components/dashboard/worktree-setup-badge';
import { commandAgentId } from '@/lib/command-agent';
import { resolveAgentType, vibingWord } from '@/components/dashboard/chat-message-item';
import { ChatFindBar } from '@/components/dashboard/chat-find-bar';
import { FindHighlightProvider } from '@/components/dashboard/chat-find-context';
import { ChatSignIn } from '@/components/dashboard/chat-sign-in';
import { FileLinkProvider } from '@/components/dashboard/file-link-context';
import type { WorkspaceFileLink } from '@/lib/message-links';
import {
  buildTranscriptItems,
  ChatTail,
  itemAgentType,
  JumpToLatestButton,
  computeTranscriptPrompts,
  computeTranscriptSpacing,
  computeTranscriptTurns,
  hasTranscriptMessages,
  opensUnderItsLine,
  orderTranscriptMessages,
  TranscriptRow,
  useArrivedRows,
  type TranscriptItem,
  type TranscriptPrompt,
} from '@/components/dashboard/session-transcript';
import { applyTurnFolds, computeTurnFolds } from '@/components/dashboard/turn-folds';
import { computeTurnFiles } from '@/components/dashboard/turn-files';
import { PromptRail } from '@/components/chat-view/prompt-rail';
import { TranscriptHeader } from '@/components/chat-view/transcript-header';
import { LoadError } from '@/components/dashboard/load-error';
import { getChatItemSearchText } from '@/lib/chat-search';
import { buildForkTranscript, lastAgentMessage, saveForkContext } from '@/lib/fork-session';
import { createAnnotation, saveAnnotationHandoff, type AnnotationSubject } from '@/lib/chat-annotations';
import { SelectionActionsMenu } from '@/components/dashboard/selection-actions-menu';
import { loadFullHistory } from '@/lib/fork-history';
import {
  FIRST_ITEM_INDEX_BASE,
  findStatus,
  pickPrependAnchor,
  searchEarlierStep,
  shiftFirstItemIndex,
  shouldLoadOlderPage,
  transcriptHeaderMode,
  type OlderPageResult,
} from '@/lib/transcript-paging';
import { OpenInSubMenu } from '@/components/files-git-panel';
import { ChatInput, PermissionModeValue, OpencodeAgentModeValue, type ChatInputHandle } from '@/components/chat-input';
import { ComposerDropOverlay, useComposerDropZone } from '@/components/composer-drop-zone';
import { matchesShortcut } from '@/lib/desktop-shortcuts';
import { extractChatAttachments } from '@/components/chat-attachments';
import { SessionEmptyState } from '@/components/dashboard/session-empty-state';
import { SessionActionsMenu } from '@/components/dashboard/session-actions-menu';
import {
  createProjectForFolder,
  fileableProjects,
  sessionProjectChoices,
} from '@/components/dashboard/session-project-choices';
import { newProjectFolder } from '@/lib/project-paths';
import { useProjects } from '@/lib/use-projects';
import type { AgentTabView } from '@/lib/workspace/layout';
import {
  SessionSummaryCard,
  SessionSummaryColumn,
  SessionSummaryToggle,
  useSessionSummary,
} from '@/components/dashboard/session-summary';
import { AgentPausedNotice } from '@/components/dashboard/agent-paused-notice';
import { AgentSummaryCard } from '@/components/dashboard/agent-summary';
import { SUMMARY_CHAT_LANE, type ChatLane } from '@/lib/session-summary';
import { useAgentChat } from './use-agent-chat';
import { useLaneGlide } from './use-lane-glide';
import { toAbsolutePath } from '@/lib/utils';
import { RenameSessionDialog, DeleteSessionDialog } from '@/components/dashboard/session-dialogs';
import { useArchiveSession } from '@/components/dashboard/archive-session';
import { hasWorkToStop } from '@/lib/started-sessions';
import { ShareLinkDialog } from '@/components/dashboard/share-link-dialog';
import { useSessionOperations, useCopyToClipboard } from '@/lib/hooks/use-session-operations';
import { useNow, useSessionLiveness } from '@/lib/hooks/use-session-liveness';
import { useStopRequest } from '@/lib/hooks/use-stop-request';
import { useMachines } from '@/lib/use-machines';
import { toast } from '@/lib/toast';
import { forgetSession, restoreSession } from '@/lib/session-cache';
import { blocksSending, isClosedByDesign, liveStateHint } from '@/lib/session-liveness';
import {
  canResumeSession,
  isWithinResumeGrace,
  resumeBlockedMessage,
  resumeBlockedShortLabel,
  resumeBlockedReason,
  resumeOnSendPlaceholder,
  resumeSession,
  shouldResumeOnSend,
} from '@/lib/session-resume';
import { AskUserQuestionSubmitPayload, buildAskUserQuestionCancelPersistMessage, buildAskUserQuestionControlMessage, buildAskUserQuestionSummaryMessage, parseAskUserQuestionPayload } from '@/components/dashboard/ask-user-question-panel';
import { isPendingQueueStatus, parseQueuePayload, queueDrainedBefore, type QueuedMessageItem } from '@/components/dashboard/queue-status';
import {
  isActionRecord,
  isControlEnvelope,
} from '@/lib/control-messages';
import {
  extractControlSettingValue,
  getPermissionModeLabel,
  buildPermissionModeRequestMessage,
  buildAgentTypeControlMessage,
  buildInterruptControlMessage,
  stripPermissionModeCommandTokens,
  extractPermissionModeFromMessage,
  findLatestPermissionMode,
  findInitialPermissionMode,
  extractAgentModeFromMessage,
  findLatestAgentMode,
  extractThinkingSettingFromMessage,
  findLatestThinkingSetting,
  findLatestModel,
  findLatestEffort,
} from '@/lib/session-control-messages';
import { messageSortKey, groupMessagesByDate } from '@/lib/message-grouping';
import {
  AGENT_CATALOG_FALLBACK,
  agentById,
  agentLabel,
  loadPersistedSelection,
  pickerAgent,
  runningSessionAgent,
  type CatalogAgent,
  type PickerAgent,
} from '@/lib/agent-catalog';
import { providerSetupHref } from '@/lib/agent-availability';
import { takeoverModes } from '@/lib/agent-modes';
import { pickForOtherAgent, pickForRunningAgent, settingsForAgent } from '@/lib/agent-switch';
import { machineAgents, machineCatalog } from '@/lib/machine-agents';
import { buildModelControlMessage, buildEffortControlMessage, extractSessionConfigFromInstance, extractAcpControlsFromInstance, runningModelUnlisted } from '@/lib/session-config-utils';
import { NO_LISTS, useMachineAgentModels } from '@/lib/hooks/use-machine-agent-models';
import {
  agentsBefore,
  loadPickedSettings,
  pickedAfterRetrieve,
  runWithFor,
  runWithOf,
  savePickedSettings,
  settingsAfter,
  settingsOnTheirWay,
  sinceAgentSwitch,
  takesRunWith,
  type RunSettings,
  type RunWith,
} from '@/lib/run-with';
import { isSettingControl, readSettingChanges } from '@/lib/setting-changes';
import { saysModeRefused } from '@/lib/mode-refusals';
import type { RunPick } from '@/components/dashboard/agent-model-picker';
import type { SettingNames } from '@/components/dashboard/setting-change-line';

// Git diff functionality moved to separate component

/**
 * True for sessions the machine daemon spawned (the headless runners register
 * with `source: "app"`; the interactive CLI wrapper registers `"terminal"`).
 * Matters because the two drive Claude's permission mode differently — see
 * `sessionPermissionModes`.
 */
function isHeadlessSpawnedSession(instance: { instance_metadata?: SessionInstanceMetadata | null } | null): boolean {
  return instance?.instance_metadata?.source === 'app';
}

/**
 * New-session query params that start a run like this one: the same folder,
 * machine and agent. A fork needs them because its carried-over history names
 * paths on that machine; "Ask in new chat" uses them for the owner.
 */
function sameRunParams(detail: AgentInstanceDetail): URLSearchParams {
  const query = new URLSearchParams();
  if (detail.project) query.set('directory', detail.project);
  if (detail.machine_id) query.set('machineId', detail.machine_id);
  // `session_config.agent` is the catalog id the daemon was spawned with;
  // `agent_type_name` is the editable row name and only a fallback (same
  // precedence the session gear uses).
  const configuredAgent =
    typeof detail.session_config?.agent === 'string' ? detail.session_config.agent.trim().toLowerCase() : '';
  const agent = configuredAgent || (detail.agent_type_name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (agent) query.set('agent', agent);
  return query;
}

function hasOpenQuestion(messages: MessageResponse[]): boolean {
  const last = newestBesidesSessionMessages(messages);
  if (!last) return false;
  return parseAskUserQuestionPayload(last) !== null || extractMessageOptions(last.content || '').options.length > 0;
}

/** Legacy remote-session marker: headless spawns used to open with a
 *  "You are starting a coding session" prompt. Dropped June 2026, so this only
 *  still identifies sessions started before then. */
function hasRemoteSessionStartMessage(messages: MessageResponse[]): boolean {
  const scanLimit = 10;
  return messages.slice(0, scanLimit).some((message) => {
    const senderType = message.sender_type?.toLowerCase() ?? '';
    const isUser = senderType === 'user' || senderType === 'human';
    if (!isUser) {
      return false;
    }
    return message.content.toLowerCase().includes('you are starting a coding session');
  });
}

/** Build the `message_metadata` for an optimistic user row, mirroring the
 *  server's shape so the row derives identically before and after the
 *  round-trip: `attachments` for the bubble, and — when the message is (or
 *  turns out to be) queued — the same `queue.status: 'queued'` stamp the echo
 *  carries, so it lands in the queued-messages bar instead of the transcript.
 *  Used both for the initial optimistic append and for the POST-response
 *  correction, so both agree on the exact shape. */
function buildOptimisticUserMetadata(
  attachments: ChatUploadedAttachment[],
  queued: boolean,
  runWith: RunWith | null,
): Record<string, unknown> | null {
  if (attachments.length === 0 && !queued && !runWith) return null;
  return {
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(runWith ? { run_with: runWith } : {}),
    ...(queued ? { queue: { status: 'queued' as const } } : {}),
  };
}

type ChatItem = TranscriptItem;

const NO_SETTINGS: RunSettings = {};

const USER_SENDER_TYPES = new Set(['user', 'human', 'USER', 'HUMAN']);

// Within this many px of the bottom we consider the user "back at the bottom"
// and re-arm follow. Strict so re-following only resumes at the very tail.
const REATTACH_PX = 8;

// Don't re-stick for drift smaller than this. Virtuoso's total height flutters
// by a few dozen px as boundary rows toggle between estimated and measured
// heights; re-scrolling for each flutter shifts the rendered range, forces a
// re-measure, and fires another height change — the open-time "shake". Staying
// put for sub-threshold gaps breaks that loop. The residual gap is < this and
// well inside atBottomThreshold, so the ↓ button stays hidden / it reads as
// "at the bottom". Genuine new content (a streamed message) exceeds this and is
// still followed.
const STICK_TOLERANCE_PX = 72;

/** A day, a greeting, and a message or two with their answers. */
const FEW_ROWS = 6;

const JUST_LOADED_MS = 5000;

const isRunningStatus = (status: string | undefined) => status === 'STARTING' || status === 'ACTIVE';

export interface ChatViewProps {
  instanceId: string;
  /** Opens a file the chat links to (a path in a message, a tool chip). Only
   *  used once the session has a machine and a folder to read it from;
   *  without it, file links render as plain text. */
  onOpenFile?: (path: string, line?: number) => void;
  /** Shows a folder a message names in the Files tree (project-relative,
   *  `''` for the project folder). Same conditions as `onOpenFile`. */
  onOpenFolder?: (path: string) => void;
  /** The summary card's changed-lines count: show the session's changes. */
  onShowChanges?: () => void;
  /** The chat sits in a workspace tab, whose strip is its title row: its
   *  actions (setup progress, ⋯, people, Share, the summary card) go in here.
   *  Nothing is drawn until it is set. */
  actionsContainer?: HTMLElement | null;
  /** Told whenever the agent starts or ends a turn. */
  onAgentWorkingChange?: (working: boolean) => void;
  /** Starts a chat in the session's folder, for `/new`. Without it, `/new`
   *  goes to the new-session page. */
  onNewChat?: () => void;
  /** Opens a new chat on a passage selected in the transcript, beside this one
   *  and on its agent. Without it, the passage goes to the new-session page. */
  onAskInNewChat?: (quote: string, agent: string | null) => void;
  /** Shows the agent this session runs as, or one of its documents. */
  onShowAgent?: (agentProfileId: string, view?: AgentTabView) => void;
  onShowAgentSessions?: (agentProfileId: string) => void;
  onSent?: () => void;
  /** The chat in use, of those on screen: the window's shortcuts (⌘F, ⌘L,
   *  ⇧⌘A) and pastes with no target act on it alone. */
  focused?: boolean;
}

export function ChatView({
  instanceId,
  onOpenFile,
  onOpenFolder,
  onShowChanges,
  actionsContainer = null,
  onAgentWorkingChange,
  onNewChat,
  onAskInNewChat,
  onShowAgent,
  onShowAgentSessions,
  onSent,
  focused = true,
}: ChatViewProps) {
  const router = useRouter();
  const dashboardContext = useAgentDashboard();
  const { updateInstanceStatus } = dashboardContext;

  // The message store (lib/message-store.ts) owns this session's messages +
  // instance metadata; the page paints whatever the store already has. A
  // session visited before renders synchronously from cache (no skeleton)
  // while the mount effect revalidates in the background.
  const storeEntry = useMessageStoreEntry(instanceId);
  const instance = useMemo<AgentInstanceDetail | null>(
    () => (storeEntry?.instance ? { ...storeEntry.instance, messages: storeEntry.messages } : null),
    [storeEntry],
  );
  // Someone else's session, shared with us, opens here too (collaboration
  // §8.2), with the chrome cut down to what the viewer's role allows. What
  // drives the owner's daemon — terminal, Files/Git, the file finder, resume —
  // and every action that manages the session (rename, pin, archive, delete,
  // share) is the owner's alone, so it is not offered at all; the row the
  // backend sends has no machine to aim it at anyway (§10.2, the second
  // layer). An editor gets the same composer as the owner, with the config
  // chips showing but not changing anything; a viewer gets no composer. An
  // absent `is_owner` (an older backend) reads as the owner, as it always did.
  const isOwner = instance?.is_owner !== false;
  const canPrompt = isOwner || instance?.access_level === 'WRITE';
  // Who "me" is, to tell my own messages from other writers'. The owner is
  // the session's first participant; anyone else asks the profile once.
  const signedInUserId = useCurrentUserId(isOwner ? null : dashboardContext.api);
  const viewerId = isOwner ? (instance?.participants?.[0]?.id ?? null) : signedInUserId;
  const viewerIdRef = useRef<string | null>(null);
  viewerIdRef.current = viewerId;
  // The session stopped being shared with us (or was deleted) while cached or
  // open: say so instead of painting a conversation we can no longer reach.
  const [accessLost, setAccessLost] = useState(false);
  useEffect(() => setAccessLost(false), [instanceId]);
  const hasOlderMessages = storeEntry?.hasOlder ?? false;
  const [loadFailure, setLoadFailure] = useState<LoadFailure | null>(null);
  useEffect(() => setLoadFailure(null), [instanceId]);
  const shownFailure = loadFailure && shouldShowLoadFailure(loadFailure) ? loadFailure : null;
  // Loading = nothing to paint yet and no failure to report. Derived, not
  // state: a cached session is never "loading", even before its revalidate.
  const isLoading = !instance && !shownFailure && !accessLost;
  const revealClass = useRevealClass(isLoading);
  // What a stored copy says about the agent (running, waiting for an answer)
  // may be hours old, so nothing acts on it until the server has answered.
  const isStoredCopy = !!instance && storeEntry?.lastFetchedAt === 0;
  const [isSending, setIsSending] = useState(false);
  // A resume is in flight, from the menu or from a send to a stopped session.
  const [isResuming, setIsResuming] = useState(false);
  const [streamEnabled] = useState(true);
  const opensAtWorkRef = useRef<boolean | null>(null);
  opensAtWorkRef.current ??=
    Date.now() - (storeEntry?.lastFetchedAt ?? 0) < JUST_LOADED_MS && isRunningStatus(instance?.status);
  const [isAgentThinking, setIsAgentThinking] = useState(
    () => isAwaitingFirstReply(instanceId) || opensAtWorkRef.current === true,
  );
  // The vibing row's *visibility*, debounced. `isAgentThinking` gets toggled
  // off→on by separate stream events (every agent message clears it; mode/status
  // pings clear it with nothing re-arming until the next content message), which
  // made the row blink and the list jitter. Showing is immediate; hiding waits a
  // grace window so those sub-second off-blips never remove the row — it only
  // disappears once the agent is genuinely idle.
  const [showThinking, setShowThinking] = useState(isAgentThinking);
  const hideThinkingTimerRef = useRef<number | null>(null);
  const [renameDialog, setRenameDialog] = useState<{
    open: boolean;
    sessionId: string;
    currentName: string;
  }>({ open: false, sessionId: '', currentName: '' });

  const [deleteDialog, setDeleteDialog] = useState<{
    open: boolean;
    sessionId: string;
    sessionName: string;
  }>({ open: false, sessionId: '', sessionName: '' });

  // Share dialog (collaboration P4). Only the owner / a project admin can mint
  // a link, and only against the cloud backend (not the logged-out desktop).
  const [shareOpen, setShareOpen] = useState(false);
  const [permissionMode, setPermissionMode] = useState<PermissionModeValue | null>(null);
  const [pendingPermissionMode, setPendingPermissionMode] = useState<PermissionModeValue | null>(null);
  const [permissionModeError, setPermissionModeError] = useState<string | null>(null);
  const [initialPermissionMode, setInitialPermissionMode] = useState<PermissionModeValue | null>(null);
  const [modeRefusals, setModeRefusals] = useState(0);
  const [opencodeAgentMode, setOpencodeAgentMode] = useState<OpencodeAgentModeValue | null>(null);
  const [pendingOpencodeAgentMode, setPendingOpencodeAgentMode] = useState<OpencodeAgentModeValue | null>(null);
  const [thinkingSettingEnabled, setThinkingSettingEnabled] = useState<boolean | null>(null);
  const [confirmedModel, setConfirmedModel] = useState<string | null>(null);
  const [pendingModel, setPendingModel] = useState<string | null>(null);
  const [confirmedEffort, setConfirmedEffort] = useState<string | null>(null);
  const [pendingEffort, setPendingEffort] = useState<string | null>(null);
  // Optimistic gear selection for ACP agents (cursor/gemini/copilot/kimi/hermes),
  // and for the mode of a Codex session that reports its own list. Their raw
  // model/mode ids aren't recognised by the claude/codex echo parsers, so we
  // apply changes optimistically here instead of waiting for an echo.
  const [acpModel, setAcpModel] = useState<string | null>(null);
  const [acpMode, setAcpMode] = useState<string | null>(null);
  const [pickedSettings, setPickedSettings] = useState<RunSettings>({});
  const pickSettings = useCallback((picked: RunSettings) => {
    setPickedSettings(picked);
    savePickedSettings(instanceId, picked);
  }, [instanceId]);
  // Whether this session was started with an initial prompt (set by the
  // new-session flow via sessionStorage). true → show the "Starting your
  // session" loader while empty; false/unknown → the idle "Session ready" card.
  const [initialPromptHint, setInitialPromptHint] = useState<boolean | null>(null);
  const pendingPermissionTimer = useRef<NodeJS.Timeout | null>(null);
  const optimisticIdsRef = useRef<string[]>([]);
  // Live mirror of the instance status for `sendMessage`'s queue prediction.
  // Kept in a ref (assigned every render) so reading it doesn't pull
  // `instance.status` into sendMessage's dep array — which would re-identity
  // the callback and re-render the memoized composer on every status flip.
  const statusRef = useRef<string | null>(null);
  statusRef.current = instance?.status ?? null;
  // The session a send should resume (see `shouldResumeOnSend`), or null when
  // a send is an ordinary one. A ref for the same reason as `statusRef`;
  // assigned every render once liveness is known, further down.
  const resumeOnSendRef = useRef<AgentInstanceDetail | null>(null);
  // Set while any resume is out (a send's or the menu's), so neither starts a
  // second relaunch. A send in that window just posts: the agent coming up
  // reads it in its catch-up.
  const resumeInFlightRef = useRef(false);
  // The session currently on screen. Fetches capture `instanceId` and compare
  // against this before touching transient UI state, so a slow response for a
  // previously viewed session can still warm that session's cache entry
  // without bleeding into the one now displayed.
  const currentInstanceIdRef = useRef(instanceId);
  currentInstanceIdRef.current = instanceId;
  const { copied: copiedSessionId, copy: copySessionId } = useCopyToClipboard();
  const { renameSession, deleteSession, markAsComplete: markComplete, markAsUnread, stopAllWork, togglePin } = useSessionOperations();
  const virtuosoRef = useRef<VirtuosoHandle>(null);
  // `isNearBottom === true` hides the floating ↓ button; it mirrors our intent
  // to follow the bottom, NOT Virtuoso's raw "is the scroller at the geometric
  // bottom" reading. `followBottomRef` is the synchronous source of truth read
  // by `followOutput` and the scroller listeners (which run outside React's
  // render cycle, so they can't read state). They're kept in sync via
  // `setFollowBottom`. We only detach (show the button) when the user
  // deliberately scrolls up — never because appended/measured content grew the
  // list out from under a still-following view. See scroller listeners below.
  const followBottomRef = useRef(true);
  // Scroller element + the signals used to tell a user-driven upward scroll
  // apart from Virtuoso's own measurement-driven scrollTop adjustments. A
  // programmatic stick-to-bottom only ever *increases* scrollTop, so a decrease
  // paired with a real wheel/touch/scrollbar gesture is the user leaving.
  const scrollerElRef = useRef<HTMLElement | null>(null);
  const [transcriptScroller, setTranscriptScroller] = useState<HTMLElement | null>(null);
  const detachSelectionDragFixRef = useRef<(() => void) | null>(null);
  const lastScrollTopRef = useRef(0);
  const userScrollUpIntentRef = useRef(false);
  const pointerScrollActiveRef = useRef(false);
  const lastTouchYRef = useRef<number | null>(null);
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  const isLoadingOlderRef = useRef(false);
  // Virtuoso's last at-top report, and how the last older page ended until
  // the list has settled after it (then it may ask for the next one).
  const atTopRef = useRef(false);
  const lastOlderPageRef = useRef<OlderPageResult | null>(null);
  const olderPageSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadOlderMessagesRef = useRef<(() => Promise<OlderPageResult>) | null>(null);
  // The row at the top of the view when an older page lands, and its top then.
  const prependAnchorRef = useRef<{ itemIndex: string; top: number } | null>(null);
  // Virtuoso's firstItemIndex and the row keys it was computed from.
  const firstItemIndexRef = useRef<{ keys: readonly string[]; index: number }>({
    keys: [],
    index: FIRST_ITEM_INDEX_BASE,
  });
  // The scroll-triggered page load in flight, if any. A fork waits for it
  // before walking the history itself: two loaders racing on the same cursor
  // would hand the store a fully-duplicate page, which it reads as "no older
  // history" and would stop the walk short.
  const olderLoadRef = useRef<Promise<void> | null>(null);
  // Message whose footer fork button is busy loading the full history.
  const [forkingMessageId, setForkingMessageId] = useState<string | null>(null);
  // Virtuoso renders incrementally and measures item heights as it goes — for a
  // long history this produces a visible "scroll down in segments" artifact on
  // first paint. Hide the list under a background overlay until either Virtuoso
  // confirms the last index is in range, or a max-wait timer trips. Once we
  // reveal, we never go back: prepending older history must stay seamless.
  const [isViewReady, setIsViewReady] = useState(false);
  const viewReadyRef = useRef(false);
  const chatInputRef = useRef<ChatInputHandle>(null);

  // Initial page size — covers most sessions in one round-trip and lets the
  // viewport paint fast. Older messages lazy-load when the user scrolls up.
  const INITIAL_MESSAGE_PAGE_SIZE = 200;
  const OLDER_MESSAGE_PAGE_SIZE = 200;
  // Longer than the gaps between Virtuoso's measurement passes after a prepend
  // (the reveal waits 220 ms for the same signal on first paint).
  const OLDER_PAGE_SETTLE_MS = 200;

  // Another word per message, but not per word of a reply that streams in.
  const vibingMessage = useMemo(
    () => vibingWord(instance?.messages.at(-1)?.content ?? ''),
    [instance?.messages.length],
  );

  // Debounce the vibing row's hide so brief isAgentThinking off-blips (mode/
  // status pings between content messages) don't flicker the row in and out.
  useEffect(() => {
    if (isAgentThinking) {
      if (hideThinkingTimerRef.current !== null) {
        window.clearTimeout(hideThinkingTimerRef.current);
        hideThinkingTimerRef.current = null;
      }
      setShowThinking(true);
      return;
    }
    if (hideThinkingTimerRef.current !== null) window.clearTimeout(hideThinkingTimerRef.current);
    hideThinkingTimerRef.current = window.setTimeout(() => {
      hideThinkingTimerRef.current = null;
      setShowThinking(false);
    }, 600);
  }, [isAgentThinking]);

  useEffect(() => () => {
    if (hideThinkingTimerRef.current !== null) window.clearTimeout(hideThinkingTimerRef.current);
  }, []);

  // Everyone who has written here, by id — a message from anyone else means a
  // new participant, so the header and attributions need the detail again.
  const participantIdsRef = useRef<Set<string>>(new Set());
  participantIdsRef.current = new Set(
    (instance?.participants ?? []).map((p) => p.id).filter((id): id is string => !!id),
  );
  // `fetchInstanceDetail` is declared further down; read through a ref.
  const refetchDetailRef = useRef<(() => Promise<void>) | null>(null);
  const detailFetchRef = useRef<{ instanceId: string; done: Promise<void> } | null>(null);
  // A catch-up handed us messages we hadn't seen, so the status we hold may be
  // stale; `handleCatchUpComplete` re-reads it from the server.
  const replayedUnseenRef = useRef(false);

  // Handle new messages from stream
  const handleNewMessage = useCallback((newMessage: MessageResponse, { replayed }: MessageDelivery) => {
    const store = getMessageStore();
    // Already known (REST hydrate and WS catch-up overlap by design): skip the
    // append AND the side effects, matching the old seenMessageIdsRef gate.
    if (store.hasMessage(instanceId, newMessage.id)) return;
    if (replayed) replayedUnseenRef.current = true;

    const isAgentMessage = newMessage.sender_type !== 'user' && newMessage.sender_type !== 'human';
    const derivedMode = extractPermissionModeFromMessage(newMessage.content);
    // Raw permission_mode value (covers ACP agents whose mode ids the claude/
    // codex validator above rejects) — used only to keep these control echoes
    // from being treated as real, status-affecting chat messages.
    const derivedRawPermission = extractControlSettingValue(newMessage.content, 'permission_mode');
    const derivedAgentMode = extractAgentModeFromMessage(newMessage.content);
    const derivedThinking = extractThinkingSettingFromMessage(newMessage.content);
    const derivedModel = extractControlSettingValue(newMessage.content, 'model');
    const derivedEffort = extractControlSettingValue(newMessage.content, 'effort');
    const refusesMode = isAgentMessage && saysModeRefused(newMessage.content);
    const isChatMessage = !derivedMode && !derivedRawPermission && !derivedAgentMode && derivedThinking === null && !derivedModel && !derivedEffort && !refusesMode;
    // Only a live message says what the session's status is now. A replayed
    // one (missed while away, delivered by the catch-up) says what it was when
    // posted: its `requires_user_input` would turn a session the user has
    // since read back to unread, and stamp the sidebar row with "now".
    // Another session's message says nothing about it either: it may be
    // queued behind a turn, or behind a question that stays open.
    const fromSession = sessionMessageOf(newMessage) !== null;
    const shouldAffectStatus = isChatMessage && !replayed && !fromSession;

    if (isAgentMessage) {
      setIsAgentThinking(false);
    }

    // (`USER_SENDER_TYPES`, not `isAgentMessage`: a live frame spells it
    // `USER`, which the lowercase test above does not recognise.)
    const sender = USER_SENDER_TYPES.has(newMessage.sender_type)
      ? (newMessage.sender_user_id ?? null)
      : null;
    if (sender && participantIdsRef.current.size > 0 && !participantIdsRef.current.has(sender)) {
      void refetchDetailRef.current?.();
    }

    // When real user message arrives, swap out the oldest pending optimistic message
    let optimisticIdToRemove: string | null = null;
    if (
      !isAgentMessage &&
      !isFromSomeoneElse(newMessage, viewerIdRef.current) &&
      optimisticIdsRef.current.length > 0
    ) {
      optimisticIdToRemove = optimisticIdsRef.current[0];
      optimisticIdsRef.current = optimisticIdsRef.current.slice(1);
    }

    if (optimisticIdToRemove) {
      store.removeMessage(instanceId, optimisticIdToRemove);
    }
    store.appendOrMerge(instanceId, [newMessage]);
    // Update status based on message, unless it's just a permission mode ping
    if (shouldAffectStatus) {
      store.patchInstance(instanceId, {
        status: newMessage.requires_user_input ? 'AWAITING_INPUT' : 'ACTIVE',
      });
    }

    if (isChatMessage && isAgentMessage && !newMessage.requires_user_input && !replayed) {
      // Agent is still working
      setIsAgentThinking(true);
    }

    // Update sidebar with latest message when status is affected
    if (shouldAffectStatus) {
      const newStatus = newMessage.requires_user_input ? 'AWAITING_INPUT' : 'ACTIVE';
      // Truncate message preview to ~50 chars for sidebar display
      updateInstanceStatus(instanceId, newStatus, newMessage.content.slice(0, 50));
    }

    if (derivedMode) {
      setPermissionMode(derivedMode);
      setPendingPermissionMode(prev => (prev === derivedMode ? null : prev));
    }

    if (derivedAgentMode) {
      setOpencodeAgentMode(derivedAgentMode);
      setPendingOpencodeAgentMode(prev => (prev === derivedAgentMode ? null : prev));
    }

    if (refusesMode) {
      setPendingPermissionMode(null);
      setPendingOpencodeAgentMode(null);
      setAcpMode(null);
      setModeRefusals((count) => count + 1);
    }

    if (derivedThinking !== null) {
      setThinkingSettingEnabled(prev => (prev === derivedThinking ? prev : derivedThinking));
    }

    if (derivedModel) {
      setConfirmedModel(derivedModel);
      setPendingModel(prev => (prev === derivedModel ? null : prev));
    }

    if (derivedEffort) {
      setConfirmedEffort(derivedEffort);
      setPendingEffort(prev => (prev === derivedEffort ? null : prev));
    }
  }, [instanceId, updateInstanceStatus]);
  
  // After a catch-up that brought messages we hadn't seen, re-read the status
  // those messages were not allowed to set. Opening a cached session needs no
  // extra fetch: its mount revalidate is already on the way. A reconnect has
  // none, and the agent may have finished (or the session been read on
  // another device) while the socket was down.
  // A stored copy whose mount fetch failed gets its refresh here too.
  const handleCatchUpComplete = useCallback(() => {
    const neverFetched = getMessageStore().getSnapshot(instanceId)?.lastFetchedAt === 0;
    if (!replayedUnseenRef.current && !neverFetched) return;
    replayedUnseenRef.current = false;
    if (detailFetchRef.current?.instanceId === instanceId) return;
    void refetchDetailRef.current?.();
  }, [instanceId]);

  const loadNewestPage = useCallback(async () => {
    const inFlight = detailFetchRef.current;
    await (inFlight?.instanceId === instanceId ? inFlight.done : refetchDetailRef.current?.());
  }, [instanceId]);

  // Handle status updates from stream
  const handleStatusUpdate = useCallback((status: string) => {
    // Handle thinking state based on status
    if (status === 'AWAITING_INPUT' || status === 'COMPLETED' || status === 'FAILED') {
      setIsAgentThinking(false);
    } else if (status === 'ACTIVE' || status === 'STARTING') {
      setIsAgentThinking(true);
    }

    getMessageStore().patchInstance(instanceId, {
      status: status as AgentInstanceDetail['status'],
    });

    // Update sidebar in real-time via SSE
    updateInstanceStatus(instanceId, status);
  }, [instanceId, updateInstanceStatus]);

  // Auto-mark REVIEWED when the user switches away from a session they were
  // viewing. The sidebar only marks a session reviewed on *open*, so a session
  // that flips to AWAITING_INPUT *while it's already on screen* (agent finished
  // its turn as you watched) keeps its blue dot until you re-open it. Since you
  // were looking at it, leaving = you've seen the last message — so clear it.
  // Skipped when the last message is a real question (ask-user-question /
  // options block): those genuinely still need your input, so the dot stays.
  const markReviewedOnLeave = useCallback((leavingId: string) => {
    const snapshot = getMessageStore().getSnapshot(leavingId);
    if (snapshot?.instance?.status !== 'AWAITING_INPUT' || snapshot.lastFetchedAt === 0) return;
    // Review state is the owner's: someone the session is shared with only
    // looked, and must not clear the owner's dot for them.
    if (snapshot.instance.is_owner === false) return;
    if (hasOpenQuestion(snapshot.messages)) return;
    // Optimistic local flip (sidebar row + cached message-store snapshot), then
    // persist. Fire-and-forget: the page is unmounting, nothing awaits it.
    updateInstanceStatus(leavingId, 'REVIEWED');
    getMessageStore().patchInstance(leavingId, { status: 'REVIEWED' });
    if (dashboardContext.api) {
      void dashboardContext.api
        .updateAgentStatus(leavingId, { status: 'REVIEWED' })
        .catch((err) => console.error('Failed to auto-mark session reviewed on leave:', err));
    }
  }, [dashboardContext, updateInstanceStatus]);
  // Read the latest callback through a ref so the leave effect can depend on
  // instanceId alone — otherwise a new `api`/callback identity would re-run the
  // effect and fire its cleanup while the session is still on screen.
  const markReviewedOnLeaveRef = useRef(markReviewedOnLeave);
  markReviewedOnLeaveRef.current = markReviewedOnLeave;
  useEffect(() => () => {
    markReviewedOnLeaveRef.current(instanceId);
  }, [instanceId]);

  // Live usage (context window + rate limits) rides instance_metadata on every
  // instance-update; merge it into the store so the composer meter repaints.
  const handleInstanceMetadata = useCallback((metadata: Record<string, unknown> | null) => {
    getMessageStore().patchInstance(instanceId, {
      instance_metadata: metadata as AgentInstanceDetail['instance_metadata'],
    });
  }, [instanceId]);

  // Liveness inputs from the same frame. For someone else's session they are
  // the only liveness there is: its row has no machine to derive it from, so
  // the relay's `live_state` verdict stands in (lib/session-liveness.ts).
  const handleInstanceUpdate = useCallback((body: InstanceBody) => {
    const patch: Partial<AgentInstanceDetail> = {};
    if (body.last_heartbeat_at) patch.last_heartbeat_at = body.last_heartbeat_at;
    if (body.live_state) patch.live_state = body.live_state as AgentInstanceDetail['live_state'];
    // Filed under another project elsewhere (the sidebar, another device, the
    // CLI): keep the ⋯ menu's checked project current. Absent = older server.
    if (body.project_id !== undefined) patch.project_id = body.project_id;
    // Linked to its task after it started (task dispatch stamps it a few
    // seconds in), or linked/unlinked elsewhere: the summary card follows.
    if (body.task_id !== undefined) patch.task_id = body.task_id;
    if (body.agent_profile_id !== undefined) patch.agent_profile_id = body.agent_profile_id;
    // What the agent offers and runs, which it reports once it is up.
    if (body.session_config && !body.grantee_view) {
      patch.session_config = body.session_config;
      // The session confirmed the pick, so the optimistic value can go.
      const { currentMode } = extractAcpControlsFromInstance({ session_config: body.session_config });
      setAcpMode((picked) => (picked === currentMode ? null : picked));
    }
    const shown = getMessageStore().getSnapshot(instanceId)?.instance;
    if (shown && agentChanged(shown, { agent_type_id: body.user_agent_id })) {
      const agent = patch.session_config?.agent;
      patch.agent_type_id = body.user_agent_id;
      if (typeof agent === 'string') patch.agent_type_name = agentLabel(agent);
      void refetchDetailRef.current?.();
    }
    if (Object.keys(patch).length > 0) getMessageStore().patchInstance(instanceId, patch);
  }, [instanceId]);

  // The tasks a sent message referenced with `#` note this session in their
  // activity, so it shows on each task's Sessions list. Fire-and-forget: the
  // message is already on its way, and a lost note costs a line on the task,
  // not the send. It never files this session under the task.
  const handleReferenceTasks = useCallback((taskIds: string[]) => {
    void dashboardContext.api?.recordReferences(instanceId, taskIds).catch((err: unknown) => {
      console.error('Failed to record referenced tasks:', err);
    });
  }, [instanceId, dashboardContext]);

  const handleTogglePin = useCallback(async () => {
    const wasPinned = !!instance?.pinned_at;
    const optimisticNext = wasPinned ? null : new Date().toISOString();
    getMessageStore().patchInstance(instanceId, { pinned_at: optimisticNext });
    dashboardContext.updateInstance(instanceId, { pinned_at: optimisticNext });

    const ok = await togglePin(instanceId, !wasPinned);
    if (!ok) {
      const original = instance?.pinned_at ?? null;
      getMessageStore().patchInstance(instanceId, { pinned_at: original });
      dashboardContext.updateInstance(instanceId, { pinned_at: original });
    }
  }, [instance?.pinned_at, instanceId, togglePin, dashboardContext]);

  // The caller's projects: the header names the one this session is filed
  // under, and the ⋯ menu's "Project ▸" offers the same choices as the sidebar
  // row's menu. The shared list; refetched when the session lands in a
  // project it doesn't have yet (one created after it loaded). Empty on the
  // logged-out desktop, whose local daemon has no projects; on a failed load
  // the header falls back to the folder and the menu drops Project.
  const { projects: loadedProjects, mutate: mutateProjects } = useProjects();
  const projects = useMemo(() => loadedProjects ?? [], [loadedProjects]);
  const instanceProjectId = instance?.project_id ?? null;
  const knowsInstanceProject =
    !instanceProjectId || !loadedProjects || loadedProjects.some((p) => p.id === instanceProjectId);
  useEffect(() => {
    if (!knowsInstanceProject) void mutateProjects();
  }, [knowsInstanceProject, mutateProjects]);
  // Moving needs manage rights on the session, so only the owner gets choices.
  const fileable = useMemo(() => (isOwner ? fileableProjects(projects) : []), [isOwner, projects]);
  const headerProject = instanceProjectId
    ? (projects.find((p) => p.id === instanceProjectId) ?? null)
    : null;

  // Optimistic like Pin: the sidebar regroups at once, rolled back on failure.
  const handleMoveToProject = useCallback(async (projectId: string | null) => {
    const previous = instance?.project_id ?? null;
    if (previous === projectId || !dashboardContext.api) return;
    getMessageStore().patchInstance(instanceId, { project_id: projectId });
    dashboardContext.updateInstance(instanceId, { project_id: projectId });
    try {
      await dashboardContext.api.updateAgentInstance(instanceId, { project_id: projectId });
    } catch (err) {
      console.error('Failed to move session to another project:', err);
      getMessageStore().patchInstance(instanceId, { project_id: previous });
      dashboardContext.updateInstance(instanceId, { project_id: previous });
      toast.error("Couldn't move the session to that project");
    }
  }, [instance?.project_id, instanceId, dashboardContext]);

  // "New project “<folder>”": a project of its own for the session's folder
  // (see `newProjectFolder`), then the session moved into it.
  const newFolder = useMemo(
    () => (isOwner && instance ? newProjectFolder(instance, projects) : null),
    [isOwner, instance, projects],
  );
  const handleMoveToNewProject = useCallback(async () => {
    const api = dashboardContext.api;
    const machineId = instance?.machine_id;
    if (!api || !machineId || !newFolder) return;
    let projectId: string;
    try {
      const project = await createProjectForFolder(api, {
        folder: newFolder,
        machineId,
        gitRemoteUrl: instance?.instance_metadata?.git_remote_url,
      });
      projectId = project.id;
    } catch (err) {
      console.error('Failed to create a project for the session folder:', err);
      toast.error("Couldn't create the project");
      return;
    }
    await handleMoveToProject(projectId);
  }, [dashboardContext.api, instance?.machine_id, instance?.instance_metadata, newFolder, handleMoveToProject]);
  
  // Handle streaming connection
  const {
    isConnected: isStreamConnected,
    error: streamError,
  } = useMessageStream({
    instanceId,
    enabled: streamEnabled && !!instance && !accessLost,
    // A shared session's frames reach this socket only through the relay's
    // watcher room; the owner's own rooms already carry theirs.
    watch: !isOwner,
    onMessage: handleNewMessage,
    onCatchUpComplete: handleCatchUpComplete,
    loadNewestPage,
    onStatusUpdate: handleStatusUpdate,
    onInstanceMetadata: handleInstanceMetadata,
    onInstanceUpdate: handleInstanceUpdate,
    onError: (err) => {
      console.error('Stream error:', err);
    },
  });

  // Single source of truth for "are we following the bottom". Keeps the
  // synchronous ref (read by followOutput + scroller listeners) and the React
  // state (drives the ↓ button) in lockstep.
  const setFollowBottom = useCallback((following: boolean) => {
    followBottomRef.current = following;
    if (following) userScrollUpIntentRef.current = false;
    setIsNearBottom(following);
  }, []);

  // Scroll the real DOM scroller to its LIVE scrollHeight rather than using
  // Virtuoso's `scrollToIndex({index:'LAST'})`, which targets an offset computed
  // from the 120px height estimate and parks a few hundred px ABOVE the true
  // bottom. Skips the correction when already within the tolerance so we don't
  // chase the measurement flutter (the source of the open-time shake). The rAF
  // re-apply covers the race where totalListHeightChanged fires before React has
  // committed the taller sizer, so the first scroll clamps to a stale height.
  const stickToBottomNow = useCallback((behavior: 'auto' | 'smooth' = 'auto') => {
    const apply = () => {
      const el = scrollerElRef.current;
      if (!el) {
        virtuosoRef.current?.scrollTo({ top: Number.MAX_SAFE_INTEGER, behavior });
        return;
      }
      const distance = el.scrollHeight - el.clientHeight - el.scrollTop;
      if (distance <= STICK_TOLERANCE_PX) return;
      el.scrollTo({ top: el.scrollHeight, behavior });
    };
    apply();
    if (behavior === 'auto') {
      requestAnimationFrame(() => {
        if (followBottomRef.current) apply();
      });
    }
  }, []);

  const snapToBottomAnchor = useCallback((behavior: 'auto' | 'smooth' = 'auto') => {
    stickToBottomNow(behavior);
    setFollowBottom(true);
  }, [stickToBottomNow, setFollowBottom]);

  const scheduleBottomAnchorSnaps = useCallback((attempts = 1, intervalMs = 50) => {
    let attempt = 0;
    const tick = () => {
      snapToBottomAnchor('auto');
      attempt += 1;
      if (attempt < attempts) {
        window.setTimeout(tick, intervalMs);
      }
    };
    tick();
  }, [snapToBottomAnchor]);

  // Not stickToBottomNow: a new width rewraps every row, and the gap that
  // leaves is real even when it is under STICK_TOLERANCE_PX.
  useEffect(() => {
    if (!transcriptScroller) return;
    let width = transcriptScroller.offsetWidth;
    const observer = new ResizeObserver(() => {
      if (transcriptScroller.offsetWidth === width) return;
      width = transcriptScroller.offsetWidth;
      if (followBottomRef.current) transcriptScroller.scrollTop = transcriptScroller.scrollHeight;
    });
    observer.observe(transcriptScroller);
    return () => observer.disconnect();
  }, [transcriptScroller]);

  // ↓ button: re-arm follow intent, then scroll the DOM scroller to its true
  // bottom (NOT scrollToIndex, which lands short — see stickToBottomNow).
  const scrollToBottom = useCallback(() => {
    setFollowBottom(true);
    stickToBottomNow('smooth');
  }, [setFollowBottom, stickToBottomNow]);

  // Re-attach the moment the view is essentially back at the bottom; detach
  // only when the user themselves drives the scroller upward off the bottom.
  const handleScrollerScroll = useCallback(() => {
    const el = scrollerElRef.current;
    if (!el) return;
    const top = el.scrollTop;
    const previousTop = lastScrollTopRef.current;
    lastScrollTopRef.current = top;
    const distanceFromBottom = el.scrollHeight - el.clientHeight - top;

    if (distanceFromBottom <= REATTACH_PX) {
      if (!followBottomRef.current) setFollowBottom(true);
      userScrollUpIntentRef.current = false;
      return;
    }

    // A decrease in scrollTop that the user actually caused (wheel up, touch
    // drag down, or a scrollbar drag) means they want to leave the bottom.
    // Virtuoso's own post-measurement corrections also decrease scrollTop but
    // carry no such gesture, so they slip past this guard and we stay stuck.
    const scrolledUp = top < previousTop - 1;
    const userDriven = userScrollUpIntentRef.current || pointerScrollActiveRef.current;
    if (scrolledUp && userDriven && followBottomRef.current) {
      setFollowBottom(false);
    }
    userScrollUpIntentRef.current = false;
  }, [setFollowBottom]);

  const handleScrollerWheel = useCallback((event: WheelEvent) => {
    prependAnchorRef.current = null;
    if (event.deltaY < 0) userScrollUpIntentRef.current = true;
  }, []);
  const handleScrollerTouchStart = useCallback((event: TouchEvent) => {
    lastTouchYRef.current = event.touches[0]?.clientY ?? null;
  }, []);
  const handleScrollerTouchMove = useCallback((event: TouchEvent) => {
    prependAnchorRef.current = null;
    const y = event.touches[0]?.clientY;
    const previousY = lastTouchYRef.current;
    if (y != null && previousY != null && y > previousY + 1) {
      userScrollUpIntentRef.current = true;
    }
    if (y != null) lastTouchYRef.current = y;
  }, []);
  const handleScrollerPointerDown = useCallback(() => {
    prependAnchorRef.current = null;
    pointerScrollActiveRef.current = true;
  }, []);
  const handleScrollerPointerUp = useCallback(() => {
    pointerScrollActiveRef.current = false;
  }, []);

  // Virtuoso owns the scroller DOM node; capture it here so we can listen for
  // raw user gestures (Virtuoso surfaces no onScroll/onWheel prop). Re-runs per
  // session because <Virtuoso key={instanceId}> remounts.
  const handleScrollerRef = useCallback((node: HTMLElement | Window | null) => {
    const previous = scrollerElRef.current;
    if (previous) {
      detachSelectionDragFixRef.current?.();
      detachSelectionDragFixRef.current = null;
      previous.removeEventListener('scroll', handleScrollerScroll);
      previous.removeEventListener('wheel', handleScrollerWheel);
      previous.removeEventListener('touchstart', handleScrollerTouchStart);
      previous.removeEventListener('touchmove', handleScrollerTouchMove);
      previous.removeEventListener('pointerdown', handleScrollerPointerDown);
      previous.removeEventListener('pointerup', handleScrollerPointerUp);
      previous.removeEventListener('pointercancel', handleScrollerPointerUp);
    }
    const element = node instanceof HTMLElement ? node : null;
    scrollerElRef.current = element;
    setTranscriptScroller(element);
    if (element) {
      // Guarantee it lands on the actual scroller (not just via className) so
      // scrolling past the last message can't rubber-band or chain to the window.
      element.style.overscrollBehavior = 'none';
      lastScrollTopRef.current = element.scrollTop;
      element.addEventListener('scroll', handleScrollerScroll, { passive: true });
      element.addEventListener('wheel', handleScrollerWheel, { passive: true });
      element.addEventListener('touchstart', handleScrollerTouchStart, { passive: true });
      element.addEventListener('touchmove', handleScrollerTouchMove, { passive: true });
      element.addEventListener('pointerdown', handleScrollerPointerDown, { passive: true });
      element.addEventListener('pointerup', handleScrollerPointerUp, { passive: true });
      element.addEventListener('pointercancel', handleScrollerPointerUp, { passive: true });
      // Drag-selecting transcript text must work on every mousedown — see
      // lib/selection-drag-fix.ts for the Blink quirks this papers over.
      const detachFix = attachSelectionDragFix(element);
      // Opt-in console trace for selection jumps that only reproduce live.
      const detachTrace = selectionTraceEnabled() ? attachSelectionDragTrace(element) : null;
      detachSelectionDragFixRef.current = () => {
        detachFix();
        detachTrace?.();
      };
    }
  }, [
    handleScrollerScroll,
    handleScrollerWheel,
    handleScrollerTouchStart,
    handleScrollerTouchMove,
    handleScrollerPointerDown,
    handleScrollerPointerUp,
  ]);

  const fetchInstanceDetail = useCallback(async () => {
    // Capture the target: the store write below stays keyed to it, so a
    // response landing after a session switch warms that session's cache
    // instead of bleeding into the one now on screen.
    const targetId = instanceId;
    const load = async () => {
      const startedAt = Date.now();
      try {
        const detail = await getInstanceDetail(targetId, {
          messageLimit: INITIAL_MESSAGE_PAGE_SIZE,
        });

        const messages: MessageResponse[] = detail.messages ?? [];
        // Authoritative hydrate: backend wins on id conflicts; optimistic rows,
        // paginated older history, and newer live rows survive (store rules).
        // If we got a full page, there's almost certainly more older history —
        // backend orders DESC + LIMIT then reverses, so a full page === N most recent.
        getMessageStore().hydrateFromDetail(targetId, detail, {
          hasOlder: messages.length >= INITIAL_MESSAGE_PAGE_SIZE,
        });
        if (currentInstanceIdRef.current !== targetId) return;
        setLoadFailure(null);
        if (isRunningStatus(detail.status)) setIsAgentThinking(true);
        else if (opensAtWorkRef.current) setIsAgentThinking(false);
        opensAtWorkRef.current = false;
      } catch (err) {
        const isGone = (err as { status?: number }).status === 404;
        if (isGone) forgetSession(targetId);
        if (currentInstanceIdRef.current !== targetId) return;
        if (isGone) {
          // Not ours to see (any more): unshared, or deleted meanwhile.
          setAccessLost(true);
          setLoadFailure(null);
          return;
        }
        console.error('Failed to fetch instance:', err);
        const failedAt = Date.now();
        setLoadFailure((previous) => recordLoadFailure(previous, { error: err, startedAt, failedAt }));
      }
    };
    const fetch = { instanceId: targetId, done: load() };
    detailFetchRef.current = fetch;
    await fetch.done;
    if (detailFetchRef.current === fetch) detailFetchRef.current = null;
  }, [instanceId]);
  refetchDetailRef.current = fetchInstanceDetail;

  const retryFetch = useCallback(() => {
    if (detailFetchRef.current?.instanceId !== instanceId) void fetchInstanceDetail();
  }, [instanceId, fetchInstanceDetail]);
  useScheduledRetry(loadFailure, retryFetch);

  // Someone else's session: a change to our access (a grant or share edited
  // or removed) or the relay evicting us from its watcher room means the role
  // on screen may be stale — re-read it, which also finds out if it is gone.
  useEffect(() => {
    if (isOwner) return;
    const client = getWsClient();
    const offUpdates = client.subscribe((payload: UpdatePayload) => {
      if (payload.body.t === 'access-changed') void fetchInstanceDetail();
    });
    const offRevoked = client.onWatchRevoked((revokedId) => {
      if (revokedId === instanceId) void fetchInstanceDetail();
    });
    return () => {
      offUpdates();
      offRevoked();
    };
  }, [isOwner, instanceId, fetchInstanceDetail]);

  // Virtuoso places the rows on screen by the heights it knows for the rows
  // above them, and a prepend can hand one of those heights to another row,
  // which leaves the view off by about a row. Each measurement pass puts the
  // remembered row back where it was.
  const rememberPrependAnchor = useCallback(() => {
    prependAnchorRef.current = null;
    const el = scrollerElRef.current;
    // Not while following the bottom (the stick keeps the tail in view) or
    // while the person drags the scrollbar.
    if (!el || followBottomRef.current || pointerScrollActiveRef.current) return;
    const rows = Array.from(el.querySelectorAll<HTMLElement>('[data-item-index]'), (row) => {
      const rect = row.getBoundingClientRect();
      return { itemIndex: Number(row.dataset.itemIndex), top: rect.top, bottom: rect.bottom };
    });
    const anchor = pickPrependAnchor(rows, el.getBoundingClientRect().top, firstItemIndexRef.current.index);
    prependAnchorRef.current = anchor ? { itemIndex: String(anchor.itemIndex), top: anchor.top } : null;
  }, []);

  const holdPrependAnchor = useCallback(() => {
    const anchor = prependAnchorRef.current;
    const el = scrollerElRef.current;
    if (!anchor || !el) return;
    const row = el.querySelector<HTMLElement>(`[data-item-index="${anchor.itemIndex}"]`);
    if (!row) return;
    const drift = row.getBoundingClientRect().top - anchor.top;
    if (Math.abs(drift) >= 1) el.scrollTop += drift;
  }, []);

  // Once a page has landed and the list stops resizing, load the next one if
  // the person is still at the top. Virtuoso measures the new rows over several
  // frames, so each height change pushes the check back.
  const armOlderPageSettle = useCallback(() => {
    if (olderPageSettleTimerRef.current) clearTimeout(olderPageSettleTimerRef.current);
    olderPageSettleTimerRef.current = setTimeout(() => {
      olderPageSettleTimerRef.current = null;
      holdPrependAnchor();
      prependAnchorRef.current = null;
      const page = lastOlderPageRef.current;
      lastOlderPageRef.current = null;
      if (!page || currentInstanceIdRef.current !== instanceId) return;
      const next = shouldLoadOlderPage(
        { kind: 'page-settled', page },
        {
          viewReady: viewReadyRef.current,
          atTop: atTopRef.current,
          hasOlder: getMessageStore().getSnapshot(instanceId)?.hasOlder ?? false,
          loading: isLoadingOlderRef.current,
        },
      );
      if (next) void loadOlderMessagesRef.current?.();
    }, OLDER_PAGE_SETTLE_MS);
  }, [instanceId, holdPrependAnchor]);

  useEffect(() => {
    atTopRef.current = false;
    lastOlderPageRef.current = null;
    prependAnchorRef.current = null;
    return () => {
      if (olderPageSettleTimerRef.current) clearTimeout(olderPageSettleTimerRef.current);
      olderPageSettleTimerRef.current = null;
    };
  }, [instanceId]);

  const loadOlderMessages = useCallback(async (): Promise<OlderPageResult> => {
    if (isLoadingOlderRef.current) return 'skipped';
    const store = getMessageStore();
    const entry = store.getSnapshot(instanceId);
    if (!entry?.hasOlder) return 'skipped';
    const oldest = entry.messages[0];
    if (!oldest || oldest.id.startsWith('optimistic-')) return 'skipped';

    isLoadingOlderRef.current = true;
    setIsLoadingOlder(true);
    let result: OlderPageResult = 'failed';
    const load = (async () => {
      try {
        const detail = await getInstanceDetail(instanceId, {
          messageLimit: OLDER_MESSAGE_PAGE_SIZE,
          beforeMessageId: oldest.id,
        });

        const older: MessageResponse[] = detail.messages ?? [];
        if (currentInstanceIdRef.current === instanceId) rememberPrependAnchor();
        // The store dedupes by id; a fully-duplicate page clears hasOlder even
        // when the size heuristic (full page ⇒ assume more remain) says otherwise.
        store.prependOlder(instanceId, oldest.id, older, older.length >= OLDER_MESSAGE_PAGE_SIZE);
        result = 'loaded';
      } catch (err) {
        console.error('Failed to load older messages:', err);
      } finally {
        isLoadingOlderRef.current = false;
        setIsLoadingOlder(false);
        olderLoadRef.current = null;
      }
    })();
    olderLoadRef.current = load;
    await load;
    if (currentInstanceIdRef.current === instanceId) {
      lastOlderPageRef.current = result;
      armOlderPageSettle();
    }
    return result;
  }, [instanceId, armOlderPageSettle, rememberPrependAnchor]);
  loadOlderMessagesRef.current = loadOlderMessages;

  const postMessageToInstance = useCallback(async (
    messageContent: string,
    attachmentIds: string[] = [],
    runWith: RunWith | null = null,
  ) => {
    const echo = await postInstanceMessage(instanceId, messageContent, attachmentIds, runWith);

    if (!isStreamConnected) {
      await fetchInstanceDetail();
    }
    return echo;
  }, [instanceId, isStreamConnected, fetchInstanceDetail]);

  // Re-arm follow intent and nudge the just-committed row into view. A direct
  // send expects to watch its message land and the reply stream in, regardless
  // of where the user was scrolled. The double rAF waits for the store-write
  // commit + Virtuoso's first re-measure before scrolling — covers the
  // send-from-up-the-scroll case where there was nothing to follow.
  const followOwnSend = useCallback(() => {
    setFollowBottom(true);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (followBottomRef.current) stickToBottomNow('auto');
      });
    });
  }, [setFollowBottom, stickToBottomNow]);

  const addOptimisticUserMessage = useCallback((
    content: string,
    attachments: ChatUploadedAttachment[] = [],
    queued = false,
    runWith: RunWith | null = null,
  ): string => {
    const optimisticId = `optimistic-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const optimisticMessage: MessageResponse = {
      id: optimisticId,
      content,
      sender_type: 'user',
      created_at: new Date().toISOString(),
      requires_user_input: false,
      message_metadata: buildOptimisticUserMetadata(attachments, queued, runWith),
    };
    optimisticIdsRef.current = [...optimisticIdsRef.current, optimisticId];
    // Flagged optimistic in the store: a background hydrate preserves it and
    // the WS watermark ignores its client-clock timestamp. It leaves when the
    // real echo arrives (handleNewMessage swaps it out) or the send fails.
    getMessageStore().appendOptimistic(instanceId, optimisticMessage);
    // A queued row lands in the composer's queue bar, not the transcript, so
    // there's no new bottom row to follow — don't yank a user reading history
    // down to the bottom.
    if (!queued) followOwnSend();
    return optimisticId;
  }, [instanceId, followOwnSend]);

  const removeOptimisticMessage = useCallback((id: string) => {
    optimisticIdsRef.current = optimisticIdsRef.current.filter(oid => oid !== id);
    getMessageStore().removeMessage(instanceId, id);
  }, [instanceId]);

  // Relaunch a stopped session after a message to it was posted. The order is
  // what delivers it: the relaunched agent's catch-up reads every user message
  // after its read cursor, so the message has to be committed before the agent
  // comes up. A launch prompt would skip the POST, but it can't carry
  // attachments and is lost if the agent fails to start.
  const resumeAfterSend = useCallback(async (target: AgentInstanceDetail) => {
    if (resumeInFlightRef.current) return;
    resumeInFlightRef.current = true;
    setIsResuming(true);
    try {
      if (await resumeForSentMessage(target)) await fetchInstanceDetail();
      else setIsAgentThinking(false);
    } finally {
      resumeInFlightRef.current = false;
      setIsResuming(false);
    }
  }, [fetchInstanceDetail]);

  const onSentRef = useRef(onSent);
  onSentRef.current = onSent;
  const nextRunWithRef = useRef<RunWith | null>(null);
  const switchWaitsForAnswerRef = useRef(false);
  const pickedSettingsRef = useRef(pickedSettings);
  pickedSettingsRef.current = pickedSettings;
  const deliverMessage = useCallback(async (
    messageContent: string,
    attachments: ChatUploadedAttachment[],
    runWith: RunWith | null,
  ) => {
    if ((!messageContent && attachments.length === 0) || isSending) return;
    onSentRef.current?.();
    // Read before the POST: a send to a stopped session resumes it afterwards.
    const resumeTarget = resumeOnSendRef.current;
    const pickedAtSend = pickedSettingsRef.current;

    // Guess where the optimistic row goes for the instant render: the backend
    // stamps a user message `queued` iff the instance was ACTIVE when it arrived
    // (agents.py), so mirror that with the status we last saw. It's only a guess
    // — local status is an async WS mirror that can lag the agent's real
    // ACTIVE⇄idle flip by a round-trip — but the POST response below corrects
    // any miss authoritatively, so this just minimizes the visible correction.
    const willQueue = statusRef.current === 'ACTIVE';

    setIsSending(true);
    setIsAgentThinking(true);

    const optimisticId = addOptimisticUserMessage(messageContent, attachments, willQueue, runWith);

    try {
      const echo = await postMessageToInstance(messageContent, attachments.map(a => a.id), runWith);
      if (runWith && pickedSettingsRef.current === pickedAtSend) pickSettings({});
      // The POST response carries the backend's real queue decision for THIS
      // message. If the guess above missed — the agent flipped ACTIVE/idle in
      // the round-trip before its status echo landed — restamp the optimistic
      // row now, off the response, so it jumps to the right place immediately
      // instead of waiting for the slower WS message echo (that lag is the
      // visible bounce). Skip if the WS echo already reconciled the row
      // (handleNewMessage swapped it out), so we don't stash a stale patch.
      const actuallyQueued = parseQueuePayload(echo)?.status === 'queued';
      if (actuallyQueued !== willQueue && getMessageStore().hasMessage(instanceId, optimisticId)) {
        getMessageStore().patchMetadata(
          instanceId,
          optimisticId,
          buildOptimisticUserMetadata(attachments, actuallyQueued, runWith),
        );
        // Corrected down into the transcript — re-arm follow so it lands in view
        // like a direct send would (the queued branch had skipped the scroll).
        if (!actuallyQueued) followOwnSend();
      }
      // Picks first_web_message_sent / first_desktop_message_sent from the
      // surface and owns its own guard. It also swallows its own storage
      // errors, which this try-block could not: an unreadable localStorage used
      // to land in the catch below and roll back a message that had in fact
      // been delivered.
      trackFirstMessageSent();
      // Not awaited: the message is in, so the composer is free while the
      // agent comes up. The Send button shows Stop until it answers.
      if (resumeTarget) void resumeAfterSend(resumeTarget);
    } catch (err) {
      console.error('Failed to send message:', err);
      removeOptimisticMessage(optimisticId);
      toast.error("Couldn't send message");
      setIsAgentThinking(false);
    } finally {
      setIsSending(false);
    }
  }, [isSending, instanceId, postMessageToInstance, addOptimisticUserMessage, removeOptimisticMessage, followOwnSend, resumeAfterSend, pickSettings]);

  const sendMessage = useCallback((messageContent: string, attachments: ChatUploadedAttachment[] = []) => {
    void deliverMessage(messageContent, attachments, switchWaitsForAnswerRef.current ? null : nextRunWithRef.current);
  }, [deliverMessage]);

  const resendMessage = useCallback(async (message: MessageResponse) => {
    try {
      const attachments = await uploadAgain(instanceId, extractChatAttachments(message.message_metadata));
      sendMessage(message.content, attachments);
    } catch (err) {
      console.error('Failed to send message again:', err);
      toast.error("Couldn't send message");
    }
  }, [instanceId, sendMessage]);

  const handleRetrieveQueued = useCallback((messageId: string) => {
    const message = getMessageStore().getSnapshot(instanceId)?.messages.find(({ id }) => id === messageId);
    const asked = message ? runWithOf(message) : null;
    if (!asked) return;
    pickSettings(pickedAfterRetrieve(asked, pickedSettingsRef.current));
  }, [instanceId, pickSettings]);

  // Memoised like the other MessageItem callbacks: a fresh function here
  // defeated MessageItem's memo and re-rendered every row on every page render.
  // An answer starts no turn, so it leaves the picked settings for the message
  // that does.
  const handleOptionClick = useCallback((option: string) => {
    void deliverMessage(option, [], null);
  }, [deliverMessage]);

  const handleAskUserQuestionSubmit = useCallback((payload: AskUserQuestionSubmitPayload) => {
    console.debug('[AskUserQuestion] Submit payload', {
      messageId: payload.message_id,
      answers: payload.answers,
      displayAnswers: payload.display_answers,
    });
    const summaryMessage = buildAskUserQuestionSummaryMessage(payload);
    const optimisticId = summaryMessage ? addOptimisticUserMessage(summaryMessage) : null;
    (async () => {
      try {
        if (summaryMessage) {
          await postMessageToInstance(summaryMessage);
        }
        await postMessageToInstance(buildAskUserQuestionControlMessage('submit', payload));
      } catch (err) {
        if (optimisticId) removeOptimisticMessage(optimisticId);
        console.error('Failed to submit AskUserQuestion answers:', err);
        toast.error("Couldn't submit your answers");
      }
    })();
  }, [postMessageToInstance, addOptimisticUserMessage, removeOptimisticMessage]);

  const handleAskUserQuestionCancel = useCallback((_messageId: string) => {
    const persistMessage = buildAskUserQuestionCancelPersistMessage();
    const optimisticId = addOptimisticUserMessage(persistMessage);
    (async () => {
      try {
        await postMessageToInstance(persistMessage);
        await postMessageToInstance(buildAskUserQuestionControlMessage('cancel'));
      } catch (err) {
        removeOptimisticMessage(optimisticId);
        console.error('Failed to cancel AskUserQuestion:', err);
        toast.error("Couldn't cancel the question");
      }
    })();
  }, [postMessageToInstance, addOptimisticUserMessage, removeOptimisticMessage]);

  const runningSettingsRef = useRef<{ model?: string | null; effort?: string | null; mode?: string | null }>({});

  const handlePermissionModeSelect = useCallback((mode: PermissionModeValue) => {
    if (pendingPermissionMode === mode) {
      return;
    }
    if (!pendingPermissionMode && permissionMode === mode) {
      return;
    }

    setPermissionModeError(null);
    setPendingPermissionMode(mode);
    postMessageToInstance(buildPermissionModeRequestMessage(mode, undefined, runningSettingsRef.current.mode)).catch(err => {
      console.error('Failed to update permission mode:', err);
      setPendingPermissionMode(prev => (prev === mode ? null : prev));
      setPermissionModeError("Couldn't update permission mode. Please try again.");
    });
  }, [pendingPermissionMode, permissionMode, postMessageToInstance]);

  const handleOpencodeAgentModeSelect = useCallback((mode: OpencodeAgentModeValue) => {
    if (pendingOpencodeAgentMode === mode) {
      return;
    }
    if (!pendingOpencodeAgentMode && opencodeAgentMode === mode) {
      return;
    }

    setPendingOpencodeAgentMode(mode);
    setOpencodeAgentMode(mode);
    postMessageToInstance(buildAgentTypeControlMessage(mode, runningSettingsRef.current.mode))
      .then(() => {
        setPendingOpencodeAgentMode(prev => (prev === mode ? null : prev));
      })
      .catch(err => {
        console.error('Failed to update agent mode:', err);
        setPendingOpencodeAgentMode(prev => (prev === mode ? null : prev));
      });
  }, [pendingOpencodeAgentMode, opencodeAgentMode, postMessageToInstance]);

  const handleModelChange = useCallback((modelId: string) => {
    const prev = pendingModel;
    setPendingModel(modelId);
    postMessageToInstance(buildModelControlMessage(modelId, runningSettingsRef.current.model)).catch((err) => {
      console.error('Failed to update model:', err);
      setPendingModel(prev);
    });
  }, [pendingModel, postMessageToInstance]);

  const handleEffortChange = useCallback((effortId: string) => {
    const prev = pendingEffort;
    setPendingEffort(effortId);
    postMessageToInstance(buildEffortControlMessage(effortId, runningSettingsRef.current.effort)).catch((err) => {
      console.error('Failed to update effort:', err);
      setPendingEffort(prev);
    });
  }, [pendingEffort, postMessageToInstance]);

  // ACP model/mode changes (cursor/gemini/copilot/kimi/hermes). The shared
  // claude/codex handlers clear their pending spinner off an echo the ACP raw
  // ids never produce, so they'd hang until the 20s timeout with the radio
  // stuck on the old value. Apply optimistically: move the selection
  // immediately, send the control message, revert only on failure.
  const handleAcpModelChange = useCallback((modelId: string) => {
    setAcpModel(modelId);
    postMessageToInstance(buildModelControlMessage(modelId, runningSettingsRef.current.model)).catch((err) => {
      console.error('Failed to update model:', err);
      setAcpModel(null);
    });
  }, [postMessageToInstance]);

  const handleAcpModeChange = useCallback((modeId: string, label?: string) => {
    setAcpMode(modeId);
    postMessageToInstance(buildPermissionModeRequestMessage(modeId, label, runningSettingsRef.current.mode)).catch((err) => {
      console.error('Failed to update mode:', err);
      setAcpMode(null);
    });
  }, [postMessageToInstance]);

  const handleCopySessionId = useCallback(async () => {
    await copySessionId(instance?.id || instanceId);
  }, [instance?.id, instanceId, copySessionId]);

  const handleRenameSession = useCallback((sessionId: string, currentName: string) => {
    setRenameDialog({ open: true, sessionId, currentName });
  }, []);

  const handleDeleteSession = useCallback((sessionId: string, sessionName: string) => {
    setDeleteDialog({ open: true, sessionId, sessionName });
  }, []);

  const performRename = useCallback(async (sessionId: string, newName: string) => {
    await renameSession(sessionId, newName);
    await fetchInstanceDetail();
  }, [renameSession, fetchInstanceDetail]);

  const performDelete = useCallback(async (sessionId: string) => {
    await deleteSession(sessionId);
  }, [deleteSession]);

  const performComplete = useCallback(async (sessionId: string) => {
    const archived = await markComplete(sessionId);
    updateInstanceStatus(sessionId, 'COMPLETED');
    await fetchInstanceDetail();
    return archived;
  }, [markComplete, updateInstanceStatus, fetchInstanceDetail]);

  const { requestArchive, archiveDialog } = useArchiveSession(performComplete);
  const taskId = instance?.task_id ?? null;
  const archiveSession = useCallback(() => {
    void requestArchive({ id: instanceId, task_id: taskId });
  }, [requestArchive, instanceId, taskId]);

  const handleMarkSessionUnread = useCallback(async (sessionId: string) => {
    updateInstanceStatus(sessionId, 'AWAITING_INPUT');
    await markAsUnread(sessionId);
    await fetchInstanceDetail();
  }, [markAsUnread, updateInstanceStatus, fetchInstanceDetail]);

  const handleOpenRenameDialog = useCallback(() => {
    if (!instance) return;

    // Helper function to extract last part of path
    const getLastPathPart = (path: string) => {
      const cleanPath = path.replace(/\/+$/, '');
      const parts = cleanPath.split('/');
      return parts[parts.length - 1] || path;
    };

    // Set initial value based on current name or project
    let currentName = '';
    if (instance.name) {
      currentName = instance.name;
    } else if (instance.project) {
      currentName = getLastPathPart(instance.project);
    }

    handleRenameSession(instanceId, currentName);
  }, [instance, instanceId, handleRenameSession]);


  // Memoize expensive computations to prevent unnecessary re-renders
  // Derived liveness for the composer. Recomputed on a timer so a session that
  // dies while the user is typing stops claiming to be reachable.
  // Liveness only speaks for sessions that still claim to be usable. A closed
  // or archived session has no agent by design and already has its own
  // placeholder and disabled state — don't override either.
  const livenessNow = useNow();
  const { machines } = useMachines(isOwner);
  const machine = machines?.find((m) => m.machine_id === instance?.machine_id);
  const chatLiveState = useSessionLiveness(isStoredCopy ? null : instance, machine);
  const chatSessionClosed = isClosedByDesign(instance?.status);
  const canResume = !isStoredCopy && canResumeSession(instance, chatLiveState);
  const resumeBlocked = resumeBlockedReason(instance, chatLiveState);
  // A resumed session has a stale heartbeat until its relaunched agent beats
  // (up to ~30s), and liveness would keep the composer locked for that whole
  // window. Read from the shared registry rather than local state: Resume is
  // also triggered from the sidebar, where this page isn't mounted yet.
  // `livenessNow` ticks so the grace expires without needing another event.
  const withinResumeGrace = isWithinResumeGrace(instanceId, livenessNow);

  const handleResumeSession = useCallback(async () => {
    if (!instance || isResuming || resumeInFlightRef.current) return;
    resumeInFlightRef.current = true;
    setIsResuming(true);
    try {
      await resumeSession(instance);
      await fetchInstanceDetail();
    } catch (error) {
      setPermissionModeError(
        error instanceof Error ? error.message : 'Failed to resume session'
      );
    } finally {
      resumeInFlightRef.current = false;
      setIsResuming(false);
    }
  }, [instance, isResuming, fetchInstanceDetail]);
  const chatLiveStateHint =
    chatSessionClosed || withinResumeGrace ? null : liveStateHint(chatLiveState);
  const livenessBlocksSending =
    !chatSessionClosed && !withinResumeGrace && blocksSending(chatLiveState);
  // A closed or stopped session that Resume would bring back: the composer
  // stays open, and a send resumes it (see `resumeAfterSend`).
  const resumeOnSend = shouldResumeOnSend(instance, chatLiveState, {
    isOwner,
    withinResumeGrace,
  });
  resumeOnSendRef.current = resumeOnSend ? instance : null;
  // Just resumed, from a send or the menu: the row can still read closed
  // until the relaunched agent reopens it, so keep the composer open over
  // that window instead of locking it again for a moment.
  const openAfterResume = withinResumeGrace && isOwner;
  // Archived, and nothing will bring it back from here: the composer is off.
  const composerClosed =
    instance?.status === 'COMPLETED' && !isStoredCopy && !resumeOnSend && !openAfterResume;

  const canSendMessage = useMemo(() => {
    if (!instance || isStoredCopy) return false;

    const lastMsg = instance.messages[instance.messages.length - 1];
    const requiresAction = lastMsg?.requires_user_input || false;
    return resumeOnSend || openAfterResume || (
      (requiresAction || instance.status === 'ACTIVE' || instance.status === 'AWAITING_INPUT' || instance.status === 'REVIEWED')
      && !['COMPLETED', 'FAILED', 'KILLED', 'DELETED'].includes(instance.status)
      // Nothing is listening: refuse input the same way an archived session
      // does, rather than accepting a message that will never be read.
      && !livenessBlocksSending
    );
  }, [instance, isStoredCopy, livenessBlocksSending, resumeOnSend, openAfterResume]);

  // Drives the composer's Send→Stop swap. `isAgentThinking` is the optimistic
  // local mirror — it flips true the instant a message is sent, so Stop shows
  // without waiting for the server's ACTIVE write; the status check covers a
  // turn that was already running when the page loaded.
  const turnOpen =
    isAgentThinking || instance?.status === 'ACTIVE' || instance?.status === 'STARTING';
  const agentGone = livenessBlocksSending && !isResuming;
  const agentIsWorking = turnOpen && !agentGone;
  const onAgentWorkingChangeRef = useRef(onAgentWorkingChange);
  onAgentWorkingChangeRef.current = onAgentWorkingChange;
  useEffect(() => {
    onAgentWorkingChangeRef.current?.(agentIsWorking);
  }, [agentIsWorking]);

  const { chatOf, menuActions, startNewChat, documentActions } = useAgentChat({ instance, isOwner, onShowAgent });

  const { stopping, begin: beginStop, cancel: cancelStop } = useStopRequest(agentIsWorking, () =>
    toast.error("Couldn't stop the agent yet", {
      description: "It hasn't answered. The stop will reach it once it reconnects.",
    }),
  );
  const handleInterrupt = useCallback(() => {
    beginStop();
    // Optimistic row first, same as a normal send: the Stop should land in
    // the transcript the moment it's pressed, ahead of the POST round-trip,
    // so the order the user sees matches the order things happened —
    // "Stop current task." and then the agent's "Interrupted" reply.
    const content = buildInterruptControlMessage();
    const optimisticId = addOptimisticUserMessage(content);
    postMessageToInstance(content).catch(err => {
      console.error('Failed to send interrupt:', err);
      // Nothing was delivered, so leaving the row would claim a stop that
      // never happened.
      removeOptimisticMessage(optimisticId);
      cancelStop();
      toast.error("Couldn't stop the agent");
    });
  }, [addOptimisticUserMessage, postMessageToInstance, removeOptimisticMessage, beginStop, cancelStop]);

  const allMessages = useMemo(() => {
    const messages = instance?.messages ?? [];
    // If both an optimistic and a real user message have the same content (race condition between
    // state commit and SSE delivery), hide the optimistic since the real one has arrived.
    // Attachment ids are part of the key so image-only messages (empty content)
    // only collide with their own echo, not with every other image-only send.
    const dedupeKey = (m: MessageResponse) =>
      `${m.content}\u0000${extractChatAttachments(m.message_metadata).map(a => a.id).join(',')}`;
    const realUserContents = new Set(
      messages
        .filter(m => !m.id.startsWith('optimistic-') && (m.sender_type === 'user' || m.sender_type === 'human' || m.sender_type === 'USER' || m.sender_type === 'HUMAN'))
        .map(dedupeKey)
    );
    return messages.filter(m =>
      !m.id.startsWith('optimistic-') || !realUserContents.has(dedupeKey(m))
    );
    // Depend on the messages array only — `instance` is a fresh reference on
    // every status/metadata patch, but reordering allMessages only matters when
    // the message list itself actually changes.
  }, [instance?.messages]);

  // FIFO self-heal for stuck `queued` rows. The queue is consumed in order, so
  // if a *later* user message is already `consumed`, every user message queued
  // *before* it was necessarily consumed too. `queueProgressAt` is the newest
  // such "known-drained" timestamp — used to recover messages left stuck at
  // `queued` when their consumed WS patch is dropped (a full refetch confirms
  // them, but the live `message-update` can be lost around a disconnect).
  //
  // Only an in-order `consumed` counts (`queueDrainedBefore`). A steered one is
  // out of order: the messages queued ahead of it are still waiting. A `none`
  // (unqueued) message is NOT proof of drain either: when the agent pauses
  // mid-turn on an AskUserQuestion it sits in AWAITING_INPUT, and messages sent
  // then — including the answer itself — are unqueued while real queued
  // messages still wait behind the paused turn. Counting either would wrongly
  // evict a still-pending queued message.
  const queueProgressAt = useMemo(
    () => queueDrainedBefore(allMessages, (m) => USER_SENDER_TYPES.has(m.sender_type)),
    [allMessages],
  );

  // True for a `queued` (or `steer`) message the agent has demonstrably moved
  // past — its live status is stale and it belongs in the transcript, not the
  // bar.
  const isDrainedQueued = useCallback(
    (m: MessageResponse) =>
      isPendingQueueStatus(parseQueuePayload(m)?.status) &&
      queueProgressAt !== null &&
      !!m.created_at &&
      m.created_at < queueProgressAt,
    [queueProgressAt],
  );

  const sessionTakesRunWith = takesRunWith(instance);
  const sentSettings = useMemo(
    () => settingsOnTheirWay(allMessages.filter((m) => !isDrainedQueued(m))),
    [allMessages, isDrainedQueued],
  );
  const runningAgentId = commandAgentId(instance?.session_config?.agent, instance?.agent_type_name);
  const arrivingAgent = sentSettings.agent && sentSettings.agent !== runningAgentId ? sentSettings.agent : null;
  const sentToRunning = arrivingAgent ? NO_SETTINGS : sentSettings;
  const switchedModel = sessionTakesRunWith ? (sentToRunning.model ?? null) : confirmedModel;
  const switchedAcpModel = sessionTakesRunWith ? (sentToRunning.model ?? null) : acpModel;
  const canSwitchAgent = sessionTakesRunWith && isOwner && !isStoredCopy && !!machine;
  const machineModelLists = useMachineAgentModels(
    dashboardContext.api,
    isOwner &&
      instance?.machine_id &&
      (canSwitchAgent || runningModelUnlisted(instance, switchedModel ?? switchedAcpModel))
      ? instance.machine_id
      : null,
  );
  const sessionCatalog = useMemo(
    () => machineCatalog(AGENT_CATALOG_FALLBACK, machine ?? null, machineModelLists ?? NO_LISTS),
    [machine, machineModelLists],
  );
  const offeredAgents = useMemo(
    () => (canSwitchAgent ? machineAgents(AGENT_CATALOG_FALLBACK, sessionCatalog, machine ?? null) : null),
    [canSwitchAgent, sessionCatalog, machine],
  );
  const ranBefore = useMemo(() => agentsBefore(allMessages), [allMessages]);
  const lastUsedConfigs = useMemo(() => loadPersistedSelection().perAgent, []);

  // A model or effort picked for one agent means nothing to the next.
  const agentAfterSent = sentSettings.agent ?? runningAgentId;
  const pickedForRef = useRef({ instanceId, agent: agentAfterSent });
  useEffect(() => {
    const before = pickedForRef.current;
    pickedForRef.current = { instanceId, agent: agentAfterSent };
    if (before.instanceId !== instanceId || !before.agent || before.agent === agentAfterSent) return;
    if (!pickedSettingsRef.current.agent) pickSettings(NO_SETTINGS);
  }, [instanceId, agentAfterSent, pickSettings]);

  // Who wrote a user message — only once more than one person has written
  // here (§8.2), so a solo session renders exactly as before (null).
  const participants = instance?.participants;
  const authorOf = useMemo(
    () => messageAuthorResolver(participants, viewerId),
    [participants, viewerId],
  );

  // Queued (not-yet-sent) user messages are lifted out of the transcript and
  // shown in a stack attached to the top of the chat input, oldest → newest.
  // Any message sent mid-turn is stamped `queued`, including control/artifact
  // messages (permission-mode, model, thinking, "Submit AskUserQuestion
  // answers.", persist_only summaries). The agent swallows those without ever
  // consuming them, so they'd sit in the bar forever — they aren't real
  // pending input. Also drop rows the agent has already drained (stale
  // `queued`), the "Waiting for your input..." placeholder, and control tokens.
  const queuedItems = useMemo<QueuedMessageItem[]>(() => {
    return allMessages
      .filter((m) => {
        if (!USER_SENDER_TYPES.has(m.sender_type)) return false;
        // `steer` rows stay in the bar (with a steering indicator) until the
        // daemon settles them to `consumed` or back to `queued`.
        if (!isPendingQueueStatus(parseQueuePayload(m)?.status)) return false;
        if (isDrainedQueued(m)) return false;
        const raw = m.content || '';
        if (raw.trim() === 'Waiting for your input...') return false;
        // Drop only genuine control directives; a prose message that merely
        // quotes control JSON is real pending input (the agent now consumes it).
        if (isControlEnvelope(raw)) return false;
        return true;
      })
      .map((m) => {
        const sent = sessionMessageOf(m);
        const { content } = extractMessageOptions(sent ? sessionMessageLine(sent) : m.content);
        const text = formatTaskNotifications(stripPermissionModeCommandTokens(content) || content) || m.content;
        const asked = runWithOf(m)?.agent;
        // Optimistic rows have no backend id yet, so cancel/retrieve can't reach
        // the server until the echo swaps in the real id — flagged so the row's
        // actions stay disabled for that sub-second round-trip.
        return {
          id: m.id,
          text,
          attachmentCount: extractChatAttachments(m.message_metadata).length,
          pending: isStoredCopy || m.id.startsWith('optimistic-'),
          steering: parseQueuePayload(m)?.status === 'steer',
          // Whose it is, once several people write here (a queued message
          // never reaches the transcript's bylines until consumed).
          author: authorOf?.(m) ?? null,
          fromSessionTitle: sent ? sent.title || 'Another session' : null,
          forAgent: asked && asked !== runningAgentId ? { id: asked, label: agentLabel(asked, sessionCatalog) } : null,
        };
      });
  }, [allMessages, isDrainedQueued, authorOf, isStoredCopy, runningAgentId, sessionCatalog]);

  // The transcript hides messages still living in the queue: genuinely pending
  // `queued` ones (shown in the stack above) and `cancelled` ones (removing
  // from the queue means "unsend"). `consumed`/`none` fall through — as does a
  // stale `queued` row the agent already drained (see `isDrainedQueued`).
  const visibleMessages = useMemo(() => {
    return allMessages.filter((m) => {
      if (!USER_SENDER_TYPES.has(m.sender_type)) return true;
      const status = parseQueuePayload(m)?.status;
      if (status === 'cancelled') return false;
      // A Stop, an AskUserQuestion answer or a changed setting is an action the
      // user already took, not pending input. It's stamped `queued` purely because it
      // lands mid-turn, but it is never surfaced in the queued-messages bar
      // either (that drops every control token), so honouring the stamp here
      // hid it entirely until the *next* message drained the queue: the
      // answer read as never given, the Stop as sent then (`isActionRecord`).
      if (isActionRecord(m.content || '') || isSettingControl(m)) return true;
      if (isPendingQueueStatus(status)) return isDrainedQueued(m);
      return true;
    });
  }, [allMessages, isDrainedQueued]);

  // Backstop for the FIFO self-heal above (which needs a *later* consumed
  // message to recover a stuck row). When the agent settles after working
  // (ACTIVE/STARTING → awaiting/done) while messages are still showing as
  // `queued`, their `consumed` WS patch was likely lost. A full refetch
  // reconciles authoritative statuses: a row the agent actually consumed moves
  // into the transcript, while a genuinely-pending row (e.g. queued behind an
  // AskUserQuestion pause) stays `queued`. Only fires when the bar is non-empty,
  // so the common (patch-arrived) path never refetches.
  const prevStatusRef = useRef<string | null>(null);
  useEffect(() => {
    const status = instance?.status ?? null;
    const prev = prevStatusRef.current;
    prevStatusRef.current = status;
    if (!status) return;
    const wasWorking = prev === 'ACTIVE' || prev === 'STARTING';
    const settled =
      status === 'AWAITING_INPUT' ||
      status === 'COMPLETED' ||
      status === 'FAILED' ||
      status === 'REVIEWED';
    if (wasWorking && settled && queuedItems.length > 0) {
      fetchInstanceDetail();
    }
  }, [instance?.status, queuedItems.length, fetchInstanceDetail]);

  // Reorder consumed-queued messages to their consumption point (see
  // messageSortKey). Stable sort keeps everything else in created_at order, so
  // only a message the agent picked up mid-turn actually moves.
  const orderedVisibleMessages = useMemo(() => {
    return [...visibleMessages].sort((a, b) => {
      const ka = messageSortKey(a);
      const kb = messageSortKey(b);
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
  }, [visibleMessages]);

  // Memoize grouped messages to avoid re-grouping on every render
  const groupedMessages = useMemo(() => groupMessagesByDate(orderedVisibleMessages), [orderedVisibleMessages]);

  // Fork: open the new-session page carrying the transcript up to this agent
  // message as a chat-history attachment, on the same machine/folder/agent so
  // the new run picks up where the old one left off (see lib/fork-session.ts).
  // The store holds only the pages the user scrolled into, so the whole
  // history is pulled in first (lib/fork-history.ts); a failed page aborts the
  // fork rather than silently starting it from the tail.
  const handleForkMessage = useCallback(
    async (message: MessageResponse) => {
      const detail = instance;
      if (!detail || forkingMessageId) return;
      setForkingMessageId(message.id);
      try {
        if (olderLoadRef.current) await olderLoadRef.current;
        isLoadingOlderRef.current = true;
        setIsLoadingOlder(true);
        try {
          await loadFullHistory({
            instanceId,
            store: getMessageStore(),
            fetchOlder: async (beforeMessageId, limit) => {
              const page = await getInstanceDetail(instanceId, { messageLimit: limit, beforeMessageId });
              return page.messages ?? [];
            },
          });
        } catch (err) {
          console.error('Failed to load the full history for the fork:', err);
          toast.error("Couldn't start the fork", {
            description: "The full history didn't load. Please try again.",
          });
          return;
        } finally {
          isLoadingOlderRef.current = false;
          setIsLoadingOlder(false);
        }
      } finally {
        setForkingMessageId(null);
      }
      if (currentInstanceIdRef.current !== instanceId) return;

      // Read the store directly rather than the memoised transcript: this
      // closure predates the pages just loaded, and the shared ordering is
      // what the transcript itself renders from.
      const messages = orderTranscriptMessages(getMessageStore().getSnapshot(instanceId)?.messages ?? []);
      const { agents } = readSettingChanges(messages);
      const { text, messageCount, omittedCount } = buildForkTranscript({
        messages,
        boundaryMessageId: message.id,
        agentTypeOf: ({ id }) => resolveAgentType(agents.get(id) ?? (detail.agent_type_name || undefined)),
        sourceTitle: detail.name,
        sourceDirectory: toAbsolutePath(detail.project, detail.home_dir),
      });
      saveForkContext({
        text,
        messageCount,
        omittedCount,
        sourceInstanceId: instanceId,
        sourceTitle: detail.name || 'Untitled session',
      });
      const query = sameRunParams(detail);
      query.set('fork', '1');
      router.push(`/dashboard/sessions/new?${query.toString()}`);
    },
    [forkingMessageId, instance, instanceId, router],
  );

  // Read through a ref: these change with every message, and the composer
  // rebuilds its command list when its props change.
  const startNewSession = () => {
    if (startNewChat) startNewChat();
    else if (onNewChat) onNewChat();
    else if (instance) router.push(`/dashboard/sessions/new?${sameRunParams(instance).toString()}`);
  };
  const forkBoundary = useMemo(() => lastAgentMessage(orderedVisibleMessages), [orderedVisibleMessages]);
  const forkSession = () => {
    if (forkBoundary) void handleForkMessage(forkBoundary);
  };
  const sessionCommands = { startNewSession, forkSession, rename: handleOpenRenameDialog };
  const sessionCommandsRef = useRef(sessionCommands);
  sessionCommandsRef.current = sessionCommands;
  const handleNewCommand = useCallback(() => sessionCommandsRef.current.startNewSession(), []);
  const handleForkCommand = useCallback(() => sessionCommandsRef.current.forkSession(), []);
  const handleRenameCommand = useCallback(() => sessionCommandsRef.current.rename(), []);

  // Selection menu → "Add to chat": the passage joins the composer's
  // annotation chips (components/dashboard/annotation-chips.tsx) at once; the
  // optional comment, and a ⌘⏎ send, follow from the menu's comment field.
  const getTranscriptScroller = useCallback(() => scrollerElRef.current, []);
  const handleAddAnnotation = useCallback(
    (quote: string, subject?: AnnotationSubject) => chatInputRef.current?.addAnnotation(quote, subject) ?? null,
    [],
  );
  const handleCommentAnnotation = useCallback((id: string, comment: string, send: boolean) => {
    chatInputRef.current?.commentAnnotation(id, comment, { send });
  }, []);

  // Selection menu → "Ask in new chat": only the selected text goes
  // along, as an annotation in the new session's composer — not the history
  // (that is what the footer's fork is for). The owner lands on this session's
  // machine, folder and agent like a fork; anyone else starts from their own.
  const handleAskInNewChat = useCallback(
    (quote: string) => {
      const detail = instance;
      if (!detail) return;
      const run = sameRunParams(detail);
      if (onAskInNewChat) {
        onAskInNewChat(quote, run.get('agent'));
        return;
      }
      saveAnnotationHandoff([createAnnotation(quote)]);
      router.push(`/dashboard/sessions/new${isOwner ? `?${run.toString()}` : ''}`);
    },
    [instance, isOwner, onAskInNewChat, router],
  );

  // Flatten groups into a single list of items for Virtuoso. `key` is stable
  // per item (separator uses date, messages use id) so Virtuoso can correctly
  // preserve scroll position when older history is prepended. The "working…"
  // indicator is NOT a row here — it lives inside the list's fixed-height
  // Footer (see VIRTUOSO_COMPONENTS), so it never resizes the list.
  const showVibing = showThinking && thinkingSettingEnabled !== false && !agentGone;

  const unfoldedItems = useMemo<ChatItem[]>(
    () => buildTranscriptItems(groupedMessages, { agentTypeName: instance?.agent_type_name }),
    [groupedMessages, instance?.agent_type_name],
  );
  const turnFolds = useMemo(
    // Not `agentIsWorking`: a computer that sleeps mid-turn would fold the turn
    // away and unfold it on waking.
    () => computeTurnFolds(unfoldedItems, { lastTurnLive: turnOpen }),
    [unfoldedItems, turnOpen],
  );
  const turnFiles = useMemo(
    () =>
      computeTurnFiles(unfoldedItems, turnFolds, (item) => itemAgentType(item, instance?.agent_type_name), {
        cwd: instance?.project ?? null,
        homeDir: instance?.home_dir ?? null,
      }),
    [unfoldedItems, turnFolds, instance?.agent_type_name, instance?.project, instance?.home_dir],
  );

  // Avatar + name over the first prompt of each run by one person, in a
  // session several people write in (empty for a solo session).
  const bylines = useMemo(() => transcriptBylines(unfoldedItems, authorOf), [unfoldedItems, authorOf]);

  // Turn-end lookup for the hover footer: only the last agent message of each
  // run since the previous user message carries copy/fork, and copying it
  // yields that whole turn. Derived from the built rows rather than the raw
  // messages so it sees exactly what renders — anything in a tool-group, a
  // thinking card or a turn fold is inside the turn but never anchors it.
  const turnCopyText = useMemo(() => computeTranscriptTurns(unfoldedItems), [unfoldedItems]);

  // Expanded tool rows/groups (and subagent-groups — same key-space, no
  // collision since their keys are prefixed distinctly: 'tools-'/message id
  // vs 'subagent-'), keyed by chat-item key. Held here rather than in the row
  // components because Virtuoso recycles offscreen rows.
  const [expandedToolItems, setExpandedToolItems] = useState<Set<string>>(new Set());
  const toggleToolItem = useCallback((key: string) => {
    setExpandedToolItems((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  // Detach from the bottom first, as a find jump does, or the follow snaps back down.
  const jumpToPrompt = useCallback(
    (prompt: TranscriptPrompt) => {
      setFollowBottom(false);
      virtuosoRef.current?.scrollToIndex({ index: prompt.itemIndex, align: 'start' });
    },
    [setFollowBottom],
  );

  // Counted as the reader's own wheel, so scrolling up over the rail leaves the bottom.
  const handlePromptRailWheel = useCallback(
    (event: WheelEvent) => {
      const el = scrollerElRef.current;
      if (!el) return;
      handleScrollerWheel(event);
      const unit =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? el.clientHeight : 1;
      el.scrollBy({ top: event.deltaY * unit });
    },
    [handleScrollerWheel],
  );

  // --- Find in conversation -------------------------------------------------
  // Client-side find over the LOADED transcript. Native ⌘F / findInPage only
  // sees Virtuoso's rendered rows; this searches the in-memory message array
  // and uses scrollToIndex to reach off-screen hits. Matches are row-level
  // (one per matching chat item) so they map 1:1 onto chatItems indices, and
  // they cover text a row only reveals once expanded — a collapsed tool use's
  // command/output, a sub-agent group's children (see lib/chat-search.ts).
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findActive, setFindActive] = useState(0);
  const [findSearchingEarlier, setFindSearchingEarlier] = useState(false);
  // The row "search earlier" found, scrolled to once the list has settled.
  const [findJumpKey, setFindJumpKey] = useState<string | null>(null);
  // Incremented by every ⌘F; the find bar focuses + selects its input on change.
  const [findFocusToken, setFindFocusToken] = useState(0);
  // Trimmed: the highlighters must use the exact term the match set was built
  // from, or a trailing space would count hits it then fails to highlight.
  const findNeedle = findQuery.trim();

  const findOpenedFolds = useMemo(() => {
    const needle = findNeedle.toLowerCase();
    const opened = new Set<string>();
    if (!findOpen || !needle || turnFolds.length === 0) return opened;
    const agentTypeName = instance?.agent_type_name;
    const byKey = new Map(unfoldedItems.map((item) => [item.key, item]));
    for (const fold of turnFolds) {
      const hit = fold.hiddenKeys.some((key) => {
        const item = byKey.get(key);
        return !!item && getChatItemSearchText(item, itemAgentType(item, agentTypeName)).toLowerCase().includes(needle);
      });
      if (hit) opened.add(fold.key);
    }
    return opened;
  }, [findOpen, findNeedle, turnFolds, unfoldedItems, instance?.agent_type_name]);

  // The rows Virtuoso draws.
  const chatItems = useMemo(() => {
    const expanded = findOpenedFolds.size ? new Set([...expandedToolItems, ...findOpenedFolds]) : expandedToolItems;
    return applyTurnFolds(unfoldedItems, turnFolds, expanded);
  }, [unfoldedItems, turnFolds, expandedToolItems, findOpenedFolds]);
  // Recomputing from the previous list is idempotent, so a render React
  // repeats or drops leaves the ref as a committed one would.
  const firstItemIndex = useMemo(() => {
    const keys = chatItems.map((item) => item.key);
    const prev = firstItemIndexRef.current;
    const index = shiftFirstItemIndex(prev.keys, prev.index, keys);
    firstItemIndexRef.current = { keys, index };
    return index;
  }, [chatItems]);
  const rowSpacing = useMemo(() => computeTranscriptSpacing(chatItems), [chatItems]);
  const arrivedRows = useArrivedRows(chatItems);
  const transcriptPrompts = useMemo(() => computeTranscriptPrompts(chatItems), [chatItems]);

  const toggleTranscriptItem = useCallback(
    (key: string) => {
      if (opensUnderItsLine(key) && !expandedToolItems.has(key)) setFollowBottom(false);
      toggleToolItem(key);
    },
    [expandedToolItems, setFollowBottom, toggleToolItem],
  );

  // Whether the list has any real message rows. We render the SessionEmptyState
  // (not the virtual list) until a real message arrives, so the Virtuoso-tied
  // overlays/buttons gate on this too.
  const hasMessageItems = hasTranscriptMessages(chatItems);

  const findMatches = useMemo(() => {
    const needle = findNeedle.toLowerCase();
    if (!findOpen || !needle) return [] as number[];
    const agentTypeName = instance?.agent_type_name;
    const hits: number[] = [];
    chatItems.forEach((item, index) => {
      if (getChatItemSearchText(item, itemAgentType(item, agentTypeName)).toLowerCase().includes(needle)) {
        hits.push(index);
      }
    });
    return hits;
  }, [chatItems, findNeedle, findOpen, instance?.agent_type_name]);

  // Chat-item key (== message id) of the focused match, for the active-row glow.
  const findActiveKey =
    findMatches.length > 0
      ? chatItems[findMatches[Math.min(findActive, findMatches.length - 1)]]?.key ?? null
      : null;

  // Stepping onto a match that lives inside a collapsed group expands it, so
  // the hit the counter promised is actually on screen (Chrome does the same
  // for <details>). Left expanded afterwards — re-collapsing as you step past
  // would resize rows under the scroll anchor.
  useEffect(() => {
    if (!findOpen || !findActiveKey) return;
    const target = findMatches[Math.min(findActive, findMatches.length - 1)];
    const activeItem = target === undefined ? undefined : chatItems[target];
    if (!activeItem || (activeItem.type !== 'tool-group' && activeItem.type !== 'subagent-group')) return;
    if (expandedToolItems.has(findActiveKey)) return;
    setExpandedToolItems((prev) => new Set(prev).add(findActiveKey));
    // Expanding grows the row by its whole detail, so recenter once it has
    // painted — otherwise the hit can land below the fold.
    const frame = requestAnimationFrame(() =>
      virtuosoRef.current?.scrollToIndex({ index: target, align: 'center' }),
    );
    return () => cancelAnimationFrame(frame);
  }, [findOpen, findActiveKey, findActive, findMatches, chatItems, expandedToolItems]);

  const scrollToMatch = useCallback(
    (matchIndex: number) => {
      const target = findMatches[matchIndex];
      if (target === undefined) return;
      // Detach from the bottom BEFORE scrolling so the measurement-driven
      // atBottomStateChange doesn't yank us back down (it re-sticks only while
      // followBottomRef is still true).
      setFollowBottom(false);
      virtuosoRef.current?.scrollToIndex({ index: target, align: 'center', behavior: 'smooth' });
    },
    [findMatches, setFollowBottom],
  );

  const gotoRelativeMatch = useCallback(
    (delta: number) => {
      if (findMatches.length === 0) return;
      const next = (((findActive + delta) % findMatches.length) + findMatches.length) % findMatches.length;
      setFindActive(next);
      scrollToMatch(next);
    },
    [findMatches.length, findActive, scrollToMatch],
  );

  const openFind = useCallback(() => {
    const selection = typeof window !== 'undefined' ? window.getSelection?.()?.toString().trim() ?? '' : '';
    if (selection) setFindQuery(selection.slice(0, 200));
    setFindOpen(true);
    // Bump on every ⌘F, not just the first: with the bar already up its mount
    // autofocus can't re-run, so a second ⌘F (from the composer, say) would
    // leave the caret where it was. The bar refocuses + selects on each bump.
    setFindFocusToken((token) => token + 1);
  }, []);

  const closeFind = useCallback(() => {
    setFindOpen(false);
    setFindSearchingEarlier(false);
    setFindJumpKey(null);
  }, []);

  const findBarStatus = findStatus({
    query: findOpen ? findQuery : '',
    matchCount: findMatches.length,
    hasOlder: hasOlderMessages,
    searchingEarlier: findSearchingEarlier,
  });

  useEffect(() => setFindSearchingEarlier(false), [instanceId]);

  // One older page at a time; each page re-runs this through the new matches.
  useEffect(() => {
    if (!findSearchingEarlier) return;
    const step = searchEarlierStep({
      matchCount: findMatches.length,
      hasOlder: hasOlderMessages,
      loading: isLoadingOlder,
    });
    if (step === 'wait') return;
    if (step === 'load') {
      void loadOlderMessages().then((page) => {
        if (page !== 'failed') return;
        setFindSearchingEarlier(false);
        toast.error("Couldn't load earlier messages", { description: 'Please try again.' });
      });
      return;
    }
    setFindSearchingEarlier(false);
    if (step === 'found') {
      // Every match is older than what was loaded before, so the newest of
      // them is the one nearest where the person was reading.
      const last = findMatches.length - 1;
      setFindActive(last);
      setFindJumpKey(chatItems[findMatches[last]]?.key ?? null);
    }
  }, [findSearchingEarlier, findMatches, chatItems, hasOlderMessages, isLoadingOlder, loadOlderMessages]);

  // Each page the search prepended kept the view on the bottom it was
  // following, and the scroll events that left behind would put it back there
  // after a jump made right away.
  const chatItemsRef = useRef(chatItems);
  chatItemsRef.current = chatItems;
  useEffect(() => {
    if (!findJumpKey) return;
    const timer = setTimeout(() => {
      setFindJumpKey(null);
      const index = chatItemsRef.current.findIndex((item) => item.key === findJumpKey);
      if (index < 0) return;
      setFollowBottom(false);
      virtuosoRef.current?.scrollToIndex({ index, align: 'center' });
    }, OLDER_PAGE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [findJumpKey, setFollowBottom]);

  // Clamp the active index when the match set shrinks (query narrowed).
  useEffect(() => {
    if (findActive > 0 && findActive > findMatches.length - 1) {
      setFindActive(Math.max(0, findMatches.length - 1));
    }
  }, [findMatches.length, findActive]);

  // Incremental find: jump to the first match whenever the query TEXT changes
  // (guarded so streamed messages mutating findMatches don't re-trigger it).
  const prevFindQueryRef = useRef('');
  useEffect(() => {
    if (!findOpen) {
      prevFindQueryRef.current = '';
      return;
    }
    if (findQuery === prevFindQueryRef.current) return;
    prevFindQueryRef.current = findQuery;
    setFindActive(0);
    setFindSearchingEarlier(false);
    setFindJumpKey(null);
    if (findMatches.length > 0) {
      setFollowBottom(false);
      virtuosoRef.current?.scrollToIndex({ index: findMatches[0], align: 'center' });
    }
  }, [findQuery, findOpen, findMatches, setFollowBottom]);

  // ⌘F / Ctrl+F opens the bar and preempts the browser's native find (which is
  // defeated by virtualization). Capture phase + preventDefault suppresses it.
  // The files panel owns ⌘F for its own surfaces (file body, git diff,
  // CodeMirror editors), so yield when it's the target: the maximized file
  // overlay is up, or focus sits inside the panel.
  useEffect(() => {
    if (!focused) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (matchesShortcut(e, 'find-in-page')) {
        const inFilesPanel = !!(document.activeElement as HTMLElement | null)?.closest('[data-files-panel]');
        if (inFilesPanel) return;
        e.preventDefault();
        openFind();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [openFind, focused]);

  // A file path an agent cited as a link in its message. Only offered once the
  // session has a machine to read the file from — otherwise the links render as
  // plain text rather than as clicks that would fail (see
  // components/dashboard/file-link-context.tsx).
  const handleOpenLinkedFile = useCallback(
    (file: WorkspaceFileLink) => onOpenFile?.(file.path, file.line),
    [onOpenFile],
  );
  const canOpenLinkedFiles = !!onOpenFile && !!instance?.machine_id && !!instance?.project;

  useEffect(() => {
    if (!focused || !instance || instance.is_owner === false || chatOf) return;
    const archivable = instance.status !== 'COMPLETED';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (matchesShortcut(e, 'session-rename')) {
        e.preventDefault();
        handleOpenRenameDialog();
      } else if (
        archivable &&
        (matchesShortcut(e, 'session-archive') || matchesShortcut(e, 'session-archive-plain'))
      ) {
        e.preventDefault();
        archiveSession();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [instance, handleOpenRenameDialog, archiveSession, focused, chatOf]);

  useEffect(() => {
    // Cold session: this fetch fills the store before first paint (skeleton
    // meanwhile). Cached session: the store already painted synchronously and
    // this same fetch is the background revalidation (stale-while-revalidate).
    fetchInstanceDetail();
    void restoreSession(instanceId);
  }, [fetchInstanceDetail, instanceId]);

  // Auto-focus chat input once per session. Depending on the whole `instance`
  // object would re-fire this effect on every WS-driven store write (i.e.
  // every streamed message), which cancels and re-arms the 100ms timer and
  // also steals focus while the user is typing. A split opening beside a chat
  // mounts it again, so only the chat in use takes the caret.
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  useEffect(() => {
    if (isLoading || isStoredCopy) return;
    const timer = setTimeout(() => {
      if (focusedRef.current) chatInputRef.current?.focus({ preventScroll: true });
    }, 100);
    return () => clearTimeout(timer);
  }, [isLoading, isStoredCopy, instanceId]);

  // Stabilization-based reveal: keep the overlay up until the list height has
  // gone N ms without changing. Virtuoso measures item heights lazily, and each
  // measurement resizes the scrollable area and bumps the scroll position to
  // keep the tail anchored — that's what produces the visible "scroll → render
  // → scroll" chunks. Waiting for height changes to stop is a tight signal for
  // "all the items in/around the viewport have been measured".
  const stabilizeTimerRef = useRef<NodeJS.Timeout | null>(null);
  const fallbackRevealTimerRef = useRef<NodeJS.Timeout | null>(null);
  const armStabilize = useCallback(() => {
    if (viewReadyRef.current) return;
    if (stabilizeTimerRef.current) clearTimeout(stabilizeTimerRef.current);
    stabilizeTimerRef.current = setTimeout(() => {
      stabilizeTimerRef.current = null;
      if (viewReadyRef.current) return;
      scheduleBottomAnchorSnaps(6);
      viewReadyRef.current = true;
      setIsViewReady(true);
    }, 220);
  }, [scheduleBottomAnchorSnaps]);

  // Virtuoso bumps total height once per item it (re)measures. The optimistic
  // row + thinking indicator measure asynchronously over several frames after a
  // send, and streamed markdown/code blocks keep resizing after they mount — so
  // a one-shot scroll on append drifts (see investigation log). Re-sticking on
  // every height change while following converges against the latest geometry;
  // it reads followBottomRef (never writes follow state) so a user scroll-up
  // that lands between two measurements still detaches cleanly.
  const handleListHeightChanged = useCallback(() => {
    armStabilize();
    holdPrependAnchor();
    if (lastOlderPageRef.current) armOlderPageSettle();
    if (followBottomRef.current) stickToBottomNow('auto');
  }, [armStabilize, holdPrependAnchor, armOlderPageSettle, stickToBottomNow]);

  useEffect(() => {
    // Gate on real messages: the virtual list only mounts once there's a
    // message row (until then SessionEmptyState renders), so arming earlier
    // would mark the view ready while Virtuoso is absent and skip the
    // first-paint holdback when the first message finally lands.
    if (!hasMessageItems || viewReadyRef.current) return;
    armStabilize();
  }, [chatItems.length, hasMessageItems, armStabilize]);

  useEffect(() => {
    setFollowBottom(true);
    lastScrollTopRef.current = 0;
    userScrollUpIntentRef.current = false;
    pointerScrollActiveRef.current = false;
    // Message identity/pagination state now lives in the store, keyed by
    // instanceId — nothing to reset here when switching sessions.
    // Re-hide the list while the new session's messages settle. We trigger a
    // first armStabilize() on mount so an instance with all items already
    // measured (e.g. a very short chat) still reveals without needing a height
    // change to fire. The fallback timer guarantees we reveal even if neither
    // signal lands (defensive — keeps a slow load from looking broken).
    if (stabilizeTimerRef.current) {
      clearTimeout(stabilizeTimerRef.current);
      stabilizeTimerRef.current = null;
    }
    if (fallbackRevealTimerRef.current) clearTimeout(fallbackRevealTimerRef.current);
    viewReadyRef.current = false;
    setIsViewReady(false);
    fallbackRevealTimerRef.current = setTimeout(() => {
      fallbackRevealTimerRef.current = null;
      if (viewReadyRef.current) return;
      scheduleBottomAnchorSnaps(6);
      viewReadyRef.current = true;
      setIsViewReady(true);
    }, 1000);
    return () => {
      if (fallbackRevealTimerRef.current) clearTimeout(fallbackRevealTimerRef.current);
    };
  }, [instanceId, scheduleBottomAnchorSnaps, setFollowBottom]);


  useEffect(() => {
    setInitialPermissionMode(null);
    setAcpModel(null);
    setAcpMode(null);
    setPickedSettings(loadPickedSettings(instanceId));
    // Read the new-session hint (kept, not consumed, so a refresh while still
    // empty stays consistent). Absent → null → idle "Session ready".
    try {
      const v = sessionStorage.getItem(`vicoa.session.${instanceId}.hasPrompt`);
      setInitialPromptHint(v === '1' ? true : v === '0' ? false : null);
    } catch {
      setInitialPromptHint(null);
    }
  }, [instanceId]);

  // The scan below leaves most settings alone when it finds none, so clear what
  // the previous agent left.
  const scannedAgentRef = useRef({ instanceId, agent: runningAgentId });
  useEffect(() => {
    const before = scannedAgentRef.current;
    scannedAgentRef.current = { instanceId, agent: runningAgentId };
    if (before.instanceId !== instanceId || !before.agent || before.agent === runningAgentId) return;
    setInitialPermissionMode(null);
    setPermissionMode(null);
    setPendingPermissionMode(null);
    setOpencodeAgentMode(null);
    setPendingOpencodeAgentMode(null);
    setThinkingSettingEnabled(null);
    setConfirmedModel(null);
    setPendingModel(null);
    setConfirmedEffort(null);
    setPendingEffort(null);
    setAcpModel(null);
    setAcpMode(null);
  }, [instanceId, runningAgentId]);

  // Full backwards scan of every message — kept on a deliberately narrow dep
  // set so a streaming burst (instance.messages identity flips per WS frame)
  // doesn't re-walk N messages × 4 scans on every tick. `handleNewMessage`
  // already updates permission/agent/thinking incrementally for live arrivals;
  // this effect just covers (a) the initial REST load, which may join a stored
  // copy without changing the oldest id, (b) older messages being prepended by
  // `loadOlderMessages`, where the oldest id changes, and (c) a refused mode,
  // where the messages say which one still runs.
  const oldestMessageId = instance?.messages?.[0]?.id ?? null;
  useEffect(() => {
    if (!instance?.messages?.length) return;
    const ownMessages = sinceAgentSwitch(instance.messages, runningAgentId);
    if (!initialPermissionMode) {
      const initialMode = findInitialPermissionMode(ownMessages);
      if (initialMode) {
        setInitialPermissionMode(initialMode);
      } else if (hasRemoteSessionStartMessage(instance.messages)) {
        setInitialPermissionMode('bypassPermissions');
      }
    }
    const latestMode = findLatestPermissionMode(ownMessages);
    setPermissionMode(latestMode);
    if (latestMode) setPendingPermissionMode(prev => (prev === latestMode ? null : prev));
    const latestThinking = findLatestThinkingSetting(ownMessages);
    if (latestThinking !== null) {
      setThinkingSettingEnabled(prev => (prev === latestThinking ? prev : latestThinking));
    }
    const latestAgentMode = findLatestAgentMode(ownMessages);
    setOpencodeAgentMode(latestAgentMode);
    if (latestAgentMode) setPendingOpencodeAgentMode(prev => (prev === latestAgentMode ? null : prev));
    const latestModel = findLatestModel(ownMessages);
    if (latestModel) {
      setConfirmedModel(prev => (prev === latestModel ? prev : latestModel));
      setPendingModel(prev => (prev === latestModel ? null : prev));
    }
    const latestEffort = findLatestEffort(ownMessages);
    if (latestEffort) {
      setConfirmedEffort(prev => (prev === latestEffort ? prev : latestEffort));
      setPendingEffort(prev => (prev === latestEffort ? null : prev));
    }
    // `instance?.messages` is intentionally NOT a dep — see comment above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instance?.id, oldestMessageId, isStoredCopy, initialPermissionMode, runningAgentId, modeRefusals]);

  useEffect(() => {
    if (pendingPermissionTimer.current) {
      clearTimeout(pendingPermissionTimer.current);
      pendingPermissionTimer.current = null;
    }

    if (pendingPermissionMode) {
      const target = pendingPermissionMode;
      const label = getPermissionModeLabel(target);
      pendingPermissionTimer.current = setTimeout(() => {
        setPendingPermissionMode(prev => (prev === target ? null : prev));
        setPermissionModeError(`Couldn't change to ${label}. Please try again.`);
        setIsAgentThinking(false);
      }, 20000);
    }

    return () => {
      if (pendingPermissionTimer.current) {
        clearTimeout(pendingPermissionTimer.current);
        pendingPermissionTimer.current = null;
      }
    };
  }, [pendingPermissionMode]);

  useEffect(() => {
    if (!permissionModeError) {
      return;
    }

    const timeout = setTimeout(() => {
      setPermissionModeError(null);
    }, 6000);

    return () => clearTimeout(timeout);
  }, [permissionModeError]);

  // The summary card (project, folder, branch, computer, task, automation):
  // docked in its own column beside the chat when the session column has room
  // for both, a menu off its header toggle when not.
  const [sessionColumn, setSessionColumn] = useState<HTMLDivElement | null>(null);
  const summary = useSessionSummary(sessionColumn, true);
  // The docked card is laid over the transcript's top right (so the chat's
  // scrollbar stays at the window's edge); what the transcript shows keeps to
  // the lane left of it.
  const chatLane = summary.docked ? SUMMARY_CHAT_LANE : null;
  // Undocked for lack of room, the card gives way to a side panel coming in.
  const panelComesIn = summary.change === 'click' ? summary.docked : !summary.docked;
  useLaneGlide(sessionColumn, chatLane, summary.change === null ? null : panelComesIn ? 'panel-in' : 'panel-out');

  // The list's header, footer and item wrapper are module-level components;
  // what they show, and the lane they keep to, come through Virtuoso's
  // `context` prop instead of closures.
  const virtuosoContext = useMemo<TranscriptListContext>(
    () => ({
      header: transcriptHeaderMode({ hasOlder: hasOlderMessages, loading: isLoadingOlder }),
      vibing: showVibing ? vibingMessage : null,
      lane: chatLane,
    }),
    [hasOlderMessages, isLoadingOlder, showVibing, vibingMessage, chatLane],
  );
  const { setFloating: setSummaryFloating } = summary;
  // The branch row's line counts open the session's changes.
  const handleShowChanges = useCallback(() => {
    setSummaryFloating(false);
    onShowChanges?.();
  }, [onShowChanges, setSummaryFloating]);

  // Drag-drop is offered only while the composer can actually take input; a
  // closed session shows no overlay and ignores drops.
  const dropEnabled = !composerClosed && canSendMessage && canPrompt;
  const drop = useComposerDropZone({
    enabled: dropEnabled,
    inUse: focused,
    onDropFiles: ({ files, folderPaths }) => {
      if (folderPaths.length > 0) chatInputRef.current?.addFolderRefs(folderPaths);
      if (files.length > 0) chatInputRef.current?.addFiles(files);
    },
    onDropMention: (text) => chatInputRef.current?.addMention(text),
    onAddAnnotation: handleAddAnnotation,
    onCommentAnnotation: handleCommentAnnotation,
    sendsComments: true,
  });

  if (isLoading) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-4xl space-y-8 animate-pulse">
          {[...Array(5)].map((_, i) => {
            const isEven = i % 2 === 0;
            return (
              <div key={i} className={`flex items-start ${isEven ? '' : 'justify-end'}`}>
                <div className={`flex ${isEven ? 'max-w-[75%]' : 'max-w-[70%]'} flex-col gap-3 ${isEven ? '' : 'items-end'}`}>
                  <div className="h-4 w-64 rounded-full bg-muted" />
                  <div className="h-4 w-[20rem] rounded-full bg-muted/70" />
                  <div className="h-4 w-36 rounded-full bg-muted/50" />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // Unshared (or deleted) under us. Beats the cached conversation: it is no
  // longer the viewer's to read, and nothing on it would work.
  if (accessLost) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1 p-6 pb-[12vh] text-center">
        <p className="text-sm text-foreground">This session is no longer available to you.</p>
        <p className="text-xs text-muted-foreground">
          It was deleted, or it is no longer shared with you.
        </p>
      </div>
    );
  }

  // Only a session with nothing to paint surfaces the error screen — when a
  // cached conversation is already on screen, a failed background revalidate
  // must not blank it (the cache stays valid).
  if (!instance) {
    return (
      shownFailure && (
        <LoadError title="Couldn't load this session" failure={shownFailure} onRetry={fetchInstanceDetail} />
      )
    );
  }

  const isClaudeCodeAgent = (instance.agent_type_name || '').toLowerCase().includes('claude');

  const agentType = resolveAgentType(instance.agent_type_name || undefined);
  const isOpencodeAgent = agentType === 'opencode';
  const isCodexAgent = agentType === 'codex';

  // Absolute project root — lets tool-use file paths render relative to it.
  const projectRootPath = toAbsolutePath(instance.project, instance.home_dir);

  const startError = instance.instance_metadata?.start_error;
  const agentPlaceholder = chatOf ? `Message ${chatOf.name}` : undefined;

  // One summary card, two homes: its own column beside the chat, or the
  // header toggle's menu. Only one shows at a time.
  const summaryCard = chatOf ? (
    <AgentSummaryCard
      profile={chatOf}
      machineId={instance.machine_id ?? null}
      messageCount={instance.messages.length}
      onShowSessions={
        onShowAgentSessions &&
        (() => {
          setSummaryFloating(false);
          onShowAgentSessions(chatOf.id);
        })
      }
      onOpenedBeside={() => setSummaryFloating(false)}
    />
  ) : (
    <SessionSummaryCard
      instance={instance}
      project={headerProject}
      isOwner={isOwner}
      messageCount={instance.messages.length}
      agentWorking={agentIsWorking}
      onShowChanges={isOwner && onShowChanges ? handleShowChanges : undefined}
      onOpenedBeside={() => setSummaryFloating(false)}
    />
  );

  // Session config snapshot: prefer session_config from backend, fall back to live state.
  const sessionConfigSnapshot = extractSessionConfigFromInstance(instance);
  const canShowSessionConfig = isClaudeCodeAgent || isCodexAgent || isOpencodeAgent;
  const shownOpencodeMode =
    opencodeAgentMode ?? (sessionConfigSnapshot.opencodeMode === 'plan' ? 'plan' : null);

  const sessionCatalogAgent = agentById(AGENT_CATALOG_FALLBACK, agentType);
  // Both native agents advertise their machine's real models onto
  // session_config — codex from its `model/list` RPC (account/version
  // filtered), claude from the catalog merged with the machine's own slugs
  // (~/.claude/settings.json + ANTHROPIC_*_MODEL). Prefer that live list over
  // the static catalog so the gear shows what the installed agent actually
  // accepts. Falls back to the catalog before the daemon's first PATCH, or on
  // a CLI too old to report. Note the opt-in gates below still resolve against
  // the *static* catalog entry, so a machine-only slug correctly gets the
  // common set of efforts/permission modes and nothing model-specific.
  const nativeLive = canShowSessionConfig ? extractAcpControlsFromInstance(instance) : null;

  const codexReportsModes = isCodexAgent && !!nativeLive?.modes.length;
  const sessionPermissionModes = (() => {
    if (codexReportsModes) return nativeLive?.modes;
    const modes = sessionCatalogAgent?.permission_modes;
    if (!modes?.length) return undefined;
    const activeModelId = switchedModel ?? sessionConfigSnapshot.model;
    const activeModel = sessionCatalogAgent?.models?.find((m) => m.id === activeModelId);
    const optIns = new Set(activeModel?.permission_modes ?? []);
    const filtered = modes.filter((m) => !m.opt_in || optIns.has(m.id));
    // Claude only: bypassPermissions is sticky in the interactive CLI — its
    // Shift+Tab cycle can't reach YOLO unless the session launched in it — so
    // the TUI wrapper can't be switched into YOLO mid-session and the gear
    // hides it there. Headless (daemon-spawned) sessions set it through the
    // SDK's set_permission_mode, so they can switch in freely. A session
    // already running in YOLO always keeps the entry so the gear can label its
    // own current value.
    if (agentType === 'claude') {
      const canUseBypass =
        isHeadlessSpawnedSession(instance) ||
        initialPermissionMode === 'bypassPermissions' ||
        permissionMode === 'bypassPermissions' ||
        sessionConfigSnapshot.permissionMode === 'bypassPermissions';
      return filtered
        .filter((m) => m.id !== 'bypassPermissions' || canUseBypass)
        .map((m) => ({ value: m.id, label: m.label }));
    }
    return filtered.map((m) => ({ value: m.id, label: m.label }));
  })();

  // OpenCode agent modes from catalog (build / plan).
  const sessionOpencodeModes = sessionCatalogAgent?.modes?.map((m) => ({ value: m.id, label: m.label }));

  // ACP agents (cursor / gemini / copilot / kimi / hermes …) aren't covered by
  // the big-3 gates above — web's resolveAgentType collapses them to "claude".
  // Source their gear from the live session_config the wrapper advertised, and
  // fall back to the *static catalog entry for the real agent id* when it isn't
  // there yet, so the gear shows immediately (these agents are all in the
  // catalog) instead of only after the wrapper's first session_config PATCH.
  const isAcpAgent = !isClaudeCodeAgent && !isCodexAgent && !isOpencodeAgent;
  // Steer (deliver a queued message into the running turn) is a per-agent
  // capability: Codex, Claude Code and pi/omp have a mid-turn primitive; ACP
  // agents and OpenCode only queue. Read from the static catalog entry — the
  // capability is fixed per agent, not per machine.
  const canSteer = agentById(AGENT_CATALOG_FALLBACK, runningAgentId)?.supports_steer === true;
  const acpLive = isAcpAgent ? extractAcpControlsFromInstance(instance) : null;
  const acpCatalogAgent = isAcpAgent ? agentById(AGENT_CATALOG_FALLBACK, runningAgentId) : undefined;
  const acpStaticModes = acpCatalogAgent?.permission_modes ?? acpCatalogAgent?.modes ?? [];
  const sessionRunningModel = canShowSessionConfig
    ? (switchedModel ?? sessionConfigSnapshot.model ?? nativeLive?.currentModel ?? null)
    : (switchedAcpModel ?? acpLive?.currentModel ?? null);
  const gearAgentId = isAcpAgent ? runningAgentId : agentType;
  const gearAgentDef: CatalogAgent | undefined = runningSessionAgent(
    AGENT_CATALOG_FALLBACK,
    gearAgentId,
    (isAcpAgent ? acpLive?.models : nativeLive?.models) ?? [],
    sessionRunningModel,
    machineModelLists?.models[gearAgentId],
  );
  const acpModels: { id: string; label: string }[] = isAcpAgent ? (gearAgentDef?.models ?? []) : [];
  const acpModes = (acpLive && acpLive.modes.length > 0)
    ? acpLive.modes
    : acpStaticModes.map((m) => ({ value: m.id, label: m.label }));
  const acpDefaultModel = acpCatalogAgent?.models?.find((m) => m.is_default)?.id ?? acpModels[0]?.id ?? null;
  const acpDefaultMode = acpStaticModes.find((m) => m.is_default)?.id ?? null;
  const acpHasControls = acpModels.length > 0 || acpModes.length > 0;

  // Gear shows for the catalog-driven big-3 and for ACP agents with controls;
  // SessionConfigDropdown self-hides when handed nothing.
  const showGear = canShowSessionConfig || acpHasControls;
  const gearPermissionModes = canShowSessionConfig ? sessionPermissionModes : (acpModes.length > 0 ? acpModes : undefined);
  // Same fallback shape as the running model: the message scan is authoritative
  // for live switches, but a session that never emitted a permission-mode
  // control message (every headless spawn — the mode rides session_config, not
  // the transcript) would otherwise render "—" instead of what it's running.
  // A session that reports its modes also says which one it runs in, which may
  // not be the one asked for.
  const offeredPick = nativeLive?.modes.some((m) => m.value === acpMode) ? acpMode : null;
  const gearCurrentPermissionMode = (codexReportsModes
    ? (offeredPick ?? sessionConfigSnapshot.permissionMode)
    : (isClaudeCodeAgent || isCodexAgent)
      ? (permissionMode ?? sessionConfigSnapshot.permissionMode)
      : (isAcpAgent ? (acpMode ?? acpLive?.currentMode ?? acpDefaultMode) : null)) as PermissionModeValue | null;
  const gearPendingPermissionMode = isAcpAgent || codexReportsModes ? null : ((isClaudeCodeAgent || isCodexAgent) ? pendingPermissionMode : null);
  const gearOnPermissionModeChange = codexReportsModes
    ? (mode: string) => handleAcpModeChange(mode, sessionPermissionModes?.find((m) => m.value === mode)?.label)
    : isAcpAgent
      ? (acpModes.length > 0 ? (mode: string) => handleAcpModeChange(mode) : undefined)
      : ((isClaudeCodeAgent || isCodexAgent) ? handlePermissionModeSelect : undefined);

  // What the session runs with now, counting messages on their way to it.
  const running: RunSettings = {
    agent: runningAgentId,
    model: (canShowSessionConfig ? sessionRunningModel : (sessionRunningModel ?? acpDefaultModel)) ?? undefined,
    effort: (sessionTakesRunWith ? sentToRunning.effort : confirmedEffort) ?? sessionConfigSnapshot.effort ?? undefined,
    mode: (isOpencodeAgent ? (shownOpencodeMode ?? 'build') : gearCurrentPermissionMode) ?? undefined,
  };
  runningSettingsRef.current = running;

  const agentDef = (id: string | undefined) =>
    id === runningAgentId ? gearAgentDef : id ? agentById(sessionCatalog, id) : undefined;
  const afterSent = settingsAfter(running, sentSettings);
  const picksOtherAgent = !!pickedSettings.agent && pickedSettings.agent !== afterSent.agent;
  // What the message written now will run with: `afterSent`, or what was picked for it.
  const next = picksOtherAgent
    ? pickedSettings
    : pickForRunningAgent(afterSent, pickedSettings, agentDef(afterSent.agent));
  nextRunWithRef.current = sessionTakesRunWith ? runWithFor(next, running, sentSettings) : null;
  const staysWithAgent = next.agent === runningAgentId;
  const runPending = !sessionTakesRunWith && !isAcpAgent && !!(pendingModel ?? pendingEffort);
  const runOf = (settings: RunSettings & { agent: string }): PickerAgent => {
    const agent = agentDef(settings.agent);
    const label = agentLabel(settings.agent, sessionCatalog);
    if (!agent) return { id: settings.agent, label, models: [], model: null, efforts: [], effort: null };
    return pickerAgent(agent, settings, { offerDefaultEffort: settings.agent !== runningAgentId });
  };
  const settingsOf = (agentId: string) =>
    settingsForAgent(agentId, {
      catalog: sessionCatalog,
      listsSettled: machineModelLists !== null,
      left: ranBefore.get(agentId),
      lastUsed: lastUsedConfigs[agentId],
      switchingFrom: afterSent,
    });
  const nextAgent = !staysWithAgent
    ? runOf({ ...next, agent: next.agent ?? runningAgentId })
    : gearAgentDef && (canShowSessionConfig || isAcpAgent)
      ? pickerAgent(
          gearAgentDef,
          sessionTakesRunWith
            ? next
            : { model: (isAcpAgent ? null : pendingModel) ?? running.model, effort: pendingEffort ?? running.effort },
        )
      : null;
  const stayingAgent = afterSent.agent ?? runningAgentId;
  const pickableIds = offeredAgents?.installed.map(({ id }) => id);
  if (pickableIds && !pickableIds.includes(stayingAgent)) pickableIds.unshift(stayingAgent);
  const pickableAgents = pickableIds?.map((id) => {
    if (id === nextAgent?.id) return nextAgent;
    return runOf({ ...(id === stayingAgent ? afterSent : settingsOf(id)), agent: id });
  });
  const handlePickRun = ({ agentId, model, effort }: RunPick) => {
    const pick = { ...(model ? { model } : {}), ...(effort !== undefined ? { effort } : {}) };
    if (!sessionTakesRunWith) {
      if (model && model !== running.model) (isAcpAgent ? handleAcpModelChange : handleModelChange)(model);
      if (effort && effort !== running.effort) handleEffortChange(effort);
      return;
    }
    if (agentId !== stayingAgent) {
      pickSettings(pickForOtherAgent(agentId === next.agent ? next : settingsOf(agentId), pick, agentDef(agentId)));
      return;
    }
    const picked = { ...(picksOtherAgent ? NO_SETTINGS : pickedSettings), ...pick };
    delete picked.agent;
    delete picked.mode;
    if (picked.model === afterSent.model) delete picked.model;
    if (picked.effort === afterSent.effort) delete picked.effort;
    pickSettings(picked);
  };
  switchWaitsForAnswerRef.current = next.agent !== afterSent.agent && hasOpenQuestion(orderedVisibleMessages);

  const nextModes = staysWithAgent ? [] : takeoverModes(agentDef(next.agent), next.model).map(({ id, label }) => ({ value: id, label }));
  // Once its message is sent, only the new agent itself can change its mode.
  const pickMode = picksOtherAgent ? (mode: string) => pickSettings({ ...pickedSettings, mode }) : undefined;

  const settingNames = (agent: string | undefined): SettingNames =>
    agent && agent !== runningAgentId && agent !== instance.agent_type_name
      ? { agent: agentById(sessionCatalog, agent) }
      : { agent: gearAgentDef, modes: isOpencodeAgent ? sessionOpencodeModes : gearPermissionModes };

  const canAnswer = canPrompt && !isStoredCopy;
  // The actions at the right of the chat's title row, the workspace strip
  // (see `actionsContainer`).
  const headerActions = (
    <div style={NO_DRAG} className="flex flex-shrink-0 items-center gap-0.5">
      {/* Worktree setup progress lives on the right with the other
          transient/action controls, not beside the branch: it comes and
          goes, and this cluster is right-anchored, so its appearance never
          shifts the ⋯ menu or the edge buttons (and this div is already
          NO_DRAG for its click). */}
      {isOwner && (
        <WorktreeSetupBadge
          instanceId={instance.id}
          machineId={instance.machine_id ?? null}
          cwd={instance.project ?? null}
        />
      )}
      {/* The ⋯ menu sits with the other action buttons, left of Share.
          It also hosts "Open in ▸": the project directory is a
          session-level target, so it belongs with the session's other
          actions rather than in its own control. The files panel keeps a
          top-level "Open in" because there the target is the file on
          screen. */}
      {!isOwner ? (
        <SessionActionsMenu
          onCopyId={() => {
            void handleCopySessionId();
          }}
          copied={copiedSessionId === (instance?.id || instanceId)}
          className="h-8 w-8 p-0 hover:bg-muted"
          iconClassName="size-3.5"
          contentClassName="font-mono"
        />
      ) : (
        <SessionActionsMenu
          isSessionInView
          extraActions={menuActions}
          trailingItems={
            chatOf ? undefined : (
              <OpenInSubMenu
                machineId={instance.machine_id ?? null}
                cwd={instance.project ?? null}
                separatorBefore
              />
            )
          }
          projectChoices={
            chatOf
              ? undefined
              : sessionProjectChoices(
                  fileable,
                  instance.project_id ?? null,
                  (projectId) => void handleMoveToProject(projectId),
                  newFolder
                    ? { folder: newFolder, onCreate: () => void handleMoveToNewProject() }
                    : undefined,
                )
          }
          onResume={() => void handleResumeSession()}
          showResume={canResume && !chatOf}
          resumeDisabledReason={
            isResuming
              ? 'Resuming…'
              : resumeBlocked
                ? resumeBlockedMessage(resumeBlocked)
                : null
          }
          resumeBlockedLabel={
            isResuming
              ? 'Resuming…'
              : resumeBlocked
                ? resumeBlockedShortLabel(resumeBlocked)
                : null
          }
          onPin={chatOf ? undefined : handleTogglePin}
          isPinned={!!instance.pinned_at}
          onShare={
            !isDesktopLocal() && instance.is_owner !== false ? () => setShareOpen(true) : undefined
          }
          onRename={chatOf ? undefined : handleOpenRenameDialog}
          onCopyId={() => {
            void handleCopySessionId();
          }}
          copied={copiedSessionId === (instance?.id || instanceId)}
          onMarkDone={
            instance.status !== 'COMPLETED' ? archiveSession : undefined
          }
          showMarkDone={instance.status !== 'COMPLETED' && !chatOf}
          onStopAllWork={
            isOwner && hasWorkToStop(instanceId, dashboardContext.recentInstances)
              ? () => void stopAllWork(instanceId)
              : undefined
          }
          onUnread={
            instance.status === 'REVIEWED'
              ? () => {
                  void handleMarkSessionUnread(instanceId);
                }
              : undefined
          }
          showUnread={instance.status === 'REVIEWED'}
          onDelete={
            chatOf
              ? undefined
              : () => {
                  const sessionName = instance.name || '';
                  handleDeleteSession(instanceId, sessionName);
                }
          }
          className="h-8 w-8 p-0 hover:bg-muted"
          iconClassName="size-3.5"
          contentClassName="font-mono"
        />
      )}
      {/* Who is in the session, beside the button that shares it. */}
      <SessionParticipants
        participants={instance.participants ?? []}
        owner={isOwner ? null : instance.owner}
        viewerRole={isOwner ? null : instance.viewer_role}
        canPrompt={canPrompt}
      />
      {/* Share sits next to the panel toggle (same visual weight); the
          ⋯ menu keeps its entry too. Same gate as the menu entry. */}
      {!isDesktopLocal() && instance.is_owner !== false && (
        <button
          type="button"
          aria-label="Share session"
          title="Share"
          onClick={() => setShareOpen(true)}
          className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded p-0 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <Share className="h-3.5 w-3.5" />
        </button>
      )}
      {/* Project, folder, branch, computer, task: docked beside the chat
          when there is room, a menu off this button when not. */}
      <SessionSummaryToggle state={summary}>{summaryCard}</SessionSummaryToggle>
    </div>
  );

  const renderRow = (item: ChatItem) => (
    <TranscriptRow
      item={item}
      agentTypeName={instance.agent_type_name}
      projectPath={projectRootPath}
      expandedKeys={expandedToolItems}
      onToggleExpanded={toggleTranscriptItem}
      findActiveKey={findActiveKey}
      onOptionClick={canAnswer ? handleOptionClick : undefined}
      onAskUserQuestionSubmit={canAnswer ? handleAskUserQuestionSubmit : undefined}
      onAskUserQuestionCancel={canAnswer ? handleAskUserQuestionCancel : undefined}
      // A fork starts on the source's machine and folder — the owner's.
      onFork={isOwner ? handleForkMessage : undefined}
      documentActions={documentActions}
      forkingMessageId={forkingMessageId}
      turnCopyText={turnCopyText}
      turnFiles={turnFiles}
      settingNames={settingNames}
      startingAgent={agentGone ? null : arrivingAgent}
      spacing={rowSpacing.get(item.key)}
      arrived={arrivedRows.has(item.key)}
      bylines={bylines}
    />
  );

  return (
    <div className="h-full flex">
      <div
        ref={setSessionColumn}
        className={cn('relative flex-1 min-w-0 flex flex-col h-full', revealClass)}
        {...drop.handlers}
      >
        {drop.dragging && <ComposerDropOverlay />}
      {/* Header with title and controls. On desktop the middle panel spans the
          full window height, so its header sits at the top edge — make it a
          drag region (harmless in the browser). Interactive children below opt
          back out with NO_DRAG so they stay clickable. In a workspace tab the
          strip is the title row: only the actions are drawn, into the strip. */}
      {actionsContainer &&
        createPortal(<TooltipProvider>{headerActions}</TooltipProvider>, actionsContainer)}

      {/* Message Stats Row */}
      {/* <div className="px-6 py-3 bg-muted/30 border-b border-border flex-shrink-0">
        <div className="flex items-center gap-6 text-sm text-muted-foreground">
          <div>
            <span className="font-medium">Total Messages: </span>
            {instance.messages.length}
          </div>
          <div>
            <span className="font-medium">User Messages: </span>
            {instance.messages.filter(m => 
              m.sender_type === 'user' || 
              m.sender_type === 'human' || 
              m.sender_type === 'USER' ||
              m.sender_type === 'HUMAN'
            ).length}
          </div>
          <div>
            <span className="font-medium">Agent Messages: </span>
            {instance.messages.filter(m => 
              !(m.sender_type === 'user' || 
                m.sender_type === 'human' || 
                m.sender_type === 'USER' ||
                m.sender_type === 'HUMAN')
            ).length}
          </div>
          <div>
            <span className="font-medium">Status: </span>
            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-muted text-muted-foreground">
              <span className="w-2 h-2 rounded-full bg-muted-foreground mr-1.5" />
              {instance.status}
            </span>
          </div>
        </div>
      </div> */}

      {/* The transcript spans the column, so its scrollbar runs down the
          window's edge; the docked summary card sits over its top right, and
          the rows keep to the lane left of the card (`chatLane`). */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-x-clip">
      {/* Messages Area - virtualized via react-virtuoso */}
      <ChatSignIn
        messages={orderedVisibleMessages}
        machine={isOwner && !isStoredCopy ? machine : undefined}
        onRetry={resendMessage}
      >
      <FileLinkProvider
        cwd={instance?.project ?? null}
        homeDir={instance?.home_dir ?? null}
        machineId={instance?.machine_id ?? null}
        openFile={canOpenLinkedFiles ? handleOpenLinkedFile : null}
        openFolder={canOpenLinkedFiles ? (onOpenFolder ?? null) : null}
      >
      <FindHighlightProvider query={findOpen ? findNeedle : ''} activeKey={findActiveKey}>
      <div className="relative flex-1 min-h-0">
        {!hasMessageItems ? (
          // No real messages yet (a lone "thinking" item doesn't count — it
          // would otherwise render as just the bare vibing text). A freshly
          // spawned / still-working session reads as active work; an idle or
          // closed session shows the static "Session ready" card.
          <div data-lane="center" className="absolute inset-0" style={laneBox(chatLane)}>
            <SessionEmptyState
              // Only the prompt-started flow shows the active "Starting your
              // session" loader; a session with no prompt (or unknown origin,
              // e.g. CLI) shows the idle "Session ready / Waiting for your
              // message" card.
              loading={initialPromptHint === true}
              vibingMessage={vibingMessage}
            />
          </div>
        ) : (
          <Virtuoso
            key={instanceId}
            ref={virtuosoRef}
            scrollerRef={handleScrollerRef}
            data={chatItems}
            // Lowered by the rows each older page adds, so the rows on screen
            // stay put instead of the new page's oldest rows taking their place.
            firstItemIndex={firstItemIndex}
            // overscroll-none kills the rubber-band/bounce when scrolling past
            // the last message (contain only stops chaining, not the bounce).
            className="absolute inset-0 overscroll-none [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar]:h-2 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-corner]:bg-transparent [&::-webkit-scrollbar-thumb]:bg-(--scrollbar-thumb) [&::-webkit-scrollbar-thumb]:rounded-full"
            // Object form with `align: 'end'` anchors the last item to the
            // bottom of the viewport on first paint — matches what a real chat
            // window looks like when you open it.
            initialTopMostItemIndex={{
              index: Math.max(0, chatItems.length - 1),
              align: 'end',
            }}
            // Rough average row height. Tightening Virtuoso's initial estimate
            // means the first scroll offset is much closer to the real bottom,
            // so the post-measurement reflow chunks are smaller and shorter.
            defaultItemHeight={120}
            alignToBottom
            // Follow on our own intent, not Virtuoso's geometric atBottom: while
            // we're sticking to the bottom, every append snaps down — even if a
            // mid-measurement reflow has Virtuoso momentarily thinking we're off
            // bottom. The scroller listeners flip the intent off the instant the
            // user scrolls up, so this never yanks them back down. `false`, not a
            // function returning it: Virtuoso calls the function only for new
            // rows, and for a row that grew takes any function as a yes.
            followOutput={isNearBottom && (() => (followBottomRef.current ? 'auto' : false))}
            // Generous so normal message growth keeps Virtuoso reporting
            // "at bottom" and doesn't churn atBottomStateChange while following.
            atBottomThreshold={100}
            atTopStateChange={(atTop) => {
              // Virtuoso's measure-then-scroll loop on first paint briefly
              // parks scrollTop at 0 before settling at the bottom — without
              // the view-ready gate, loadOlderMessages fires there, prepends
              // 200 rows, and forces another full reflow.
              atTopRef.current = atTop;
              const load = shouldLoadOlderPage(
                { kind: 'reached-top' },
                {
                  viewReady: viewReadyRef.current,
                  atTop,
                  hasOlder: hasOlderMessages,
                  loading: isLoadingOlderRef.current,
                },
              );
              if (load) void loadOlderMessages();
            }}
            atBottomStateChange={(atBottom) => {
              // Reaching the bottom always re-arms follow + hides the button.
              if (atBottom) {
                setFollowBottom(true);
              } else if (followBottomRef.current) {
                // Off the bottom while still following = involuntary drift (a
                // user scroll-up would already have flipped followBottomRef via
                // the scroller listeners). This is the trailing signal after the
                // measurement burst stops, so re-stick here or we'd stay parked
                // above the bottom with no button (the reported bug).
                stickToBottomNow('auto');
              } else {
                setIsNearBottom(false);
              }
            }}
            // Each item Virtuoso measures bumps total height — once those bumps
            // stop for ~160 ms we know the measure-and-adjust cycle has settled
            // and it's safe to reveal. armStabilize() resets the debounce on
            // every change, so a long burst of measurements still waits.
            totalListHeightChanged={handleListHeightChanged}
            // Keep a tall band of rows above the viewport MEASURED rather than
            // virtualized: when only the bottom rows are rendered, Virtuoso
            // estimates the rest at defaultItemHeight (120px, ~4x too tall for
            // short messages), so the total height — and thus the "bottom" we
            // stick to — swings by hundreds of px as rows toggle between
            // estimated and measured. That swing is what the stick was chasing
            // (the bounce). A large top band means small scrolls near the bottom
            // don't re-virtualize the active region, so the total stays stable
            // and the only height changes left are real per-message growth.
            increaseViewportBy={{ top: 3000, bottom: 1200 }}
            computeItemKey={(_, item) => item.key}
            itemContent={(_, item) => renderRow(item)}
            context={virtuosoContext}
            components={VIRTUOSO_COMPONENTS}
          />
        )}

        {/* Copy / Add to chat / Ask in new chat on a text selection. */}
        {hasMessageItems && (
          <SelectionActionsMenu
            getContainer={getTranscriptScroller}
            onAddToChat={canPrompt && !composerClosed ? handleAddAnnotation : undefined}
            onCommentAnnotation={handleCommentAnnotation}
            onAskInNewChat={handleAskInNewChat}
          />
        )}

        {isViewReady && hasMessageItems && (
          <PromptRail
            prompts={transcriptPrompts}
            scroller={transcriptScroller}
            laneLeft={chatLane?.left ?? 0}
            onJump={jumpToPrompt}
            onWheel={handlePromptRailWheel}
          />
        )}

        {/* Holds back the paint until Virtuoso has measured and scrolled to the
           tail. Without this the list visibly seeks down through 3-4 reposition
           steps as item heights are discovered. A chat of a few rows is drawn
           on it meanwhile, where the list will have it, so it opens with no
           blank. */}
        {!isViewReady && hasMessageItems && (
          <div
            inert
            className="absolute inset-0 z-10 flex flex-col justify-end overflow-hidden bg-background pointer-events-none"
          >
            {chatItems.length <= FEW_ROWS && (
              <>
                {chatItems.map((item) => (
                  <div key={item.key} style={lanePadding(chatLane)}>
                    {renderRow(item)}
                  </div>
                ))}
                <VIRTUOSO_COMPONENTS.Footer context={virtuosoContext} />
              </>
            )}
          </div>
        )}

        <JumpToLatestButton
          shown={isViewReady && !isNearBottom && hasMessageItems}
          onClick={scrollToBottom}
          // Centred on the lane, not the column, while the card is docked.
          style={chatLane ? { left: `calc(50% + ${(chatLane.left - chatLane.right) / 2}px)` } : undefined}
        />

        {/* Find-in-conversation bar. */}
        {findOpen && (
          <ChatFindBar
            query={findQuery}
            focusToken={findFocusToken}
            onQueryChange={setFindQuery}
            matchCount={findMatches.length}
            activeOrdinal={findMatches.length > 0 ? findActive + 1 : 0}
            scope={findBarStatus === 'loaded-only' || findBarStatus === 'searching' ? findBarStatus : undefined}
            onSearchEarlier={() => setFindSearchingEarlier(true)}
            onNext={() => (findBarStatus === 'loaded-only' ? setFindSearchingEarlier(true) : gotoRelativeMatch(1))}
            onPrev={() => gotoRelativeMatch(-1)}
            onClose={closeFind}
            clearRight={chatLane?.right}
          />
        )}
      </div>
      </FindHighlightProvider>
      </FileLinkProvider>
      </ChatSignIn>
      <SessionSummaryColumn state={summary}>{summaryCard}</SessionSummaryColumn>
      </div>

      {/* Git Changes Button */}
      {/* {instance.git_diff && (() => {
        const stats = getGitDiffStats(instance.git_diff);
        return (
          <div className="flex-shrink-0 border-border bg-muted/5">
            <div className="px-4 pt-4">
              <div className="max-w-4xl mx-auto">
                <div className="flex items-end gap-3 w-full">
                  <button
                    onClick={() => setShowGitDiffPanel(true)}
                    className="flex-1 flex items-center justify-between px-4 py-2.5 bg-background border border-border rounded-full hover:bg-muted/50 hover:border-muted-foreground/20 hover:shadow-md transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                  >
                    <div className="flex items-center gap-3">
                      <GitBranch className="w-4 h-4 text-muted-foreground" />
                      <div className="flex items-center gap-2 text-sm">
                        <span className="text-foreground font-medium">{stats.files} file{stats.files !== 1 ? 's' : ''} changed</span>
                        {stats.additions > 0 && (
                          <span className="text-emerald-600 font-medium">+{stats.additions}</span>
                        )}
                        {stats.deletions > 0 && (
                          <span className="text-red-600 font-medium">-{stats.deletions}</span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <ChevronDown className="w-4 h-4 text-muted-foreground rotate-[-90deg]" />
                    </div>
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()} */}

      {/* Fixed Chat Input at Bottom. Its band spans the column; with the
          summary docked, the box itself lines up with the transcript above. */}
      <div className="flex-shrink-0 bg-muted/10">
        <div
          className="p-4"
          style={
            chatLane ? { paddingLeft: 16 + chatLane.left, paddingRight: 16 + chatLane.right } : undefined
          }
        >
          <div data-lane="center" className="max-w-4xl mx-auto">
            {!composerClosed && permissionModeError && (
              <div
                role="alert"
                className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-amber-200/70 bg-amber-50/80 px-4 py-2 text-xs text-amber-900 shadow-sm"
              >
                <div className="flex items-start gap-2">
                  <p className="leading-5">{permissionModeError}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setPermissionModeError(null)}
                  className="flex items-center self-center text-amber-700 font-normal transition hover:text-amber-900"
                  aria-label="Dismiss permission mode error"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}
            {isStoredCopy && loadFailure && (
              <div className="mb-2 text-xs text-yellow-600">
                This is the copy saved on this device.{' '}
                <button
                  type="button"
                  onClick={() => void fetchInstanceDetail()}
                  className="cursor-pointer underline underline-offset-2"
                >
                  Refresh to continue
                </button>
              </div>
            )}
            {/* Suppressed when liveness is the reason input is refused — the
                composer placeholder already says so, more specifically. A
                failed start keeps its reason up even while a send can retry. */}
            {!isStoredCopy && instance.status !== 'COMPLETED' && (!canSendMessage || instance.status === 'FAILED') && instance.status !== 'STARTING' && !livenessBlocksSending && (
              <div className={`mb-2 text-xs ${instance.status === 'FAILED' ? 'text-red-600' : 'text-yellow-600'}`}>
                {instance.status === 'FAILED'
                  ? startError
                    ? `This session failed to start: ${startError}`
                    : "This session failed to start. See the message above for the reason (most often the agent CLI isn't signed in on that machine)."
                  : instance.status === 'KILLED'
                  ? 'This session was stopped and is no longer accepting input.'
                  : 'Agent not accepting input in current status'}
              </div>
            )}
            {!composerClosed && streamError && (
              <div className="mb-2 text-xs text-orange-600">
                Streaming connection error - messages will refresh manually
              </div>
            )}
            {chatOf && <AgentPausedNotice profile={chatOf} />}
            {canPrompt ? (
              <ChatInput
                ref={chatInputRef}
                windowInputs={focused}
                canSendMessage={canSendMessage}
                onSendMessage={sendMessage}
                isSending={isSending}
                permissionMode={staysWithAgent ? gearCurrentPermissionMode : next.mode}
                pendingPermissionMode={staysWithAgent ? gearPendingPermissionMode : null}
                onPermissionModeChange={staysWithAgent && isOwner ? gearOnPermissionModeChange : pickMode}
                sessionPermissionModes={staysWithAgent ? gearPermissionModes : nextModes}
                showControlSettings={showGear || !staysWithAgent}
                // Someone else's session: what it runs shows, only the owner
                // changes it. A stopped one has no agent to apply a change
                // until a send resumes it, and the resume relaunches with the
                // stored config.
                controlSettingsReadOnly={
                  staysWithAgent ? !isOwner || resumeOnSend || isStoredCopy : !picksOtherAgent
                }
                onInterrupt={handleInterrupt}
                agentActive={agentIsWorking && !isStoredCopy}
                stopping={stopping}
                instanceId={instanceId}
                agentType={staysWithAgent ? agentType : resolveAgentType(next.agent)}
                commandAgent={next.agent ?? runningAgentId}
                usageProviderId={runningAgentId}
                // `@` mentions list files on the session's machine — the owner's.
                projectPath={isOwner ? toAbsolutePath(instance.project, instance.home_dir) : undefined}
                machineId={instance.machine_id ?? null}
                sessionOpencodeModes={staysWithAgent ? sessionOpencodeModes : nextModes}
                opencodeAgentMode={staysWithAgent ? shownOpencodeMode : next.mode}
                pendingOpencodeAgentMode={staysWithAgent ? pendingOpencodeAgentMode : null}
                onOpencodeAgentModeChange={
                  !staysWithAgent ? pickMode : isOwner && isOpencodeAgent ? handleOpencodeAgentModeSelect : undefined
                }
                disabled={composerClosed}
                placeholder={
                  composerClosed
                    ? 'Session closed. This chat is no longer available for new messages.'
                    : resumeOnSend
                      ? agentPlaceholder ?? resumeOnSendPlaceholder(instance.status)
                      : !isOwner && livenessBlocksSending
                        ? "This session's agent isn't running. Only its owner can resume it."
                        : (chatLiveStateHint ?? agentPlaceholder)
                }
                nextAgent={nextAgent}
                agents={pickableAgents}
                missingAgents={offeredAgents?.missing}
                onSetUpAgent={(agentId) => router.push(providerSetupHref(agentId, instance.machine_id ?? null))}
                onPickRun={isOwner ? handlePickRun : undefined}
                runPending={runPending}
                // Unlike the mode, a pick can wait for the message that
                // resumes the session, if its agent reads it from there.
                runReadOnly={!isOwner || isStoredCopy || (resumeOnSend && !sessionTakesRunWith)}
                onRetrieveQueued={handleRetrieveQueued}
                usage={instance.instance_metadata?.usage ?? null}
                queuedItems={queuedItems}
                canSteer={canSteer}
                // `#` references list the viewer's own sessions and tasks, so
                // they are offered in the owner's own session only.
                referencesEnabled={isOwner}
                onReferenceTasks={handleReferenceTasks}
                onNewSession={isOwner ? handleNewCommand : undefined}
                newSessionHint={chatOf ? `Start a new chat with ${chatOf.name}` : undefined}
                onForkSession={isOwner && forkBoundary ? handleForkCommand : undefined}
                onRenameSession={isOwner && !chatOf ? handleRenameCommand : undefined}
              />
            ) : (
              // A viewer reads along; sending is for the owner and editors.
              <p className="py-2 text-center text-xs text-muted-foreground">
                You can view this session. Only its owner and editors can send messages.
              </p>
            )}
          </div>
        </div>
      </div>

      </div>

      {/* Session Dialogs */}
      <ShareLinkDialog
        open={shareOpen}
        onOpenChange={setShareOpen}
        target={
          instance
            ? {
                kind: 'session',
                instanceId: instance.id,
                title: instance.name || 'Untitled session',
                projectId: instance.project_id ?? null,
              }
            : null
        }
      />
      <RenameSessionDialog
        open={renameDialog.open}
        onOpenChange={(open) => setRenameDialog(prev => ({ ...prev, open }))}
        sessionId={renameDialog.sessionId}
        currentName={renameDialog.currentName}
        onRename={performRename}
      />

      {archiveDialog}

      <DeleteSessionDialog
        open={deleteDialog.open}
        onOpenChange={(open) => setDeleteDialog(prev => ({ ...prev, open }))}
        sessionId={deleteDialog.sessionId}
        sessionName={deleteDialog.sessionName}
        onDelete={performDelete}
      />

    </div>
  );
}

/** What the transcript list's header/footer need to know; passed via Virtuoso `context`. */
interface TranscriptListContext {
  header: 'spinner' | 'spacer';
  /** The "working…" word to show under the last message, or null while idle. */
  vibing: string | null;
  /** Where the rows sit while the summary card is docked; null for the full width. */
  lane: ChatLane | null;
}

/** Padding that keeps a full-width list part inside the chat lane. */
function lanePadding(lane: ChatLane | null | undefined): CSSProperties | undefined {
  return lane ? { paddingLeft: lane.left, paddingRight: lane.right } : undefined;
}

/** Offsets that fit an `absolute inset-0` box to the chat lane. */
function laneBox(lane: ChatLane | null): CSSProperties | undefined {
  return lane ? { left: lane.left, right: lane.right } : undefined;
}

// Virtuoso treats each entry as a React component *type*, so these must be
// module-level: an inline `{ Header: () => … }` object hands it a new type per
// render and remounts the header/footer every time.
const VIRTUOSO_COMPONENTS = {
  Header: ({ context }: { context?: TranscriptListContext }) => (
    <TranscriptHeader mode={context?.header ?? 'spacer'} style={lanePadding(context?.lane)} />
  ),
  Footer: ({ context }: { context?: TranscriptListContext }) => (
    <div style={lanePadding(context?.lane)}>
      <ChatTail working={context?.vibing ?? null} />
    </div>
  ),
  // Every row's wrapper. Virtuoso's own props (its data-* attributes and
  // style) must reach the div, or it can't measure the row; `item` is data,
  // not an attribute, so it stays off the DOM.
  Item: ({ context, item: _item, ...props }: ItemProps<ChatItem> & { context?: TranscriptListContext }) => (
    <div {...props} style={{ ...props.style, ...lanePadding(context?.lane) }} />
  ),
};
