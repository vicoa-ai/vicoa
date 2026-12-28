'use client';

import { useState, useRef, useCallback, useEffect, useMemo, memo, forwardRef, useImperativeHandle } from 'react';
import { Button } from '@/components/ui/button';
import { CollapseOf } from '@/components/ui/collapse';
import { StateIcon } from '@/components/ui/icon-swap';
import { RefreshCw, ArrowUp, Square, X, File as FileIcon } from 'lucide-react';
import { formatFileSize } from '@/components/chat-attachments';
import { useMessageDraft } from '@/lib/hooks/use-message-draft';
import { useSlashCommands } from '@/lib/hooks/use-slash-commands';
import { useSlashMenu } from '@/lib/hooks/use-slash-menu';
import { useAppCommands, type AppCommandTargets } from '@/lib/hooks/use-app-commands';
import { MentionTextarea } from '@/components/mention-textarea';
import { appendMention, type ChipTextareaHandle } from '@/components/chip-textarea/chip-textarea';
import type { AgentType, SlashCommand } from '@/lib/constants/slash-commands';
import { AgentModelPicker, type RunPick } from '@/components/dashboard/agent-model-picker';
import { SessionModeChip } from '@/components/dashboard/session-config-dropdown';
import type { PickerAgent } from '@/lib/agent-catalog';
import { AddToChatMenu } from '@/components/dashboard/add-to-chat-menu';
import {
  PluginComposerActions,
  usePluginComposerMenuItems,
} from '@/components/plugins/plugin-composer-actions';
import type { ComposerContext } from '@/lib/plugins/composer';
import { ChatUsageIndicator, type ChatUsageHandle } from '@/components/chat-usage-indicator';
import { fetchProviderUsageWindows, providerHasUsageFetcher } from '@/lib/provider-usage';
import { deriveUsageView } from '@/lib/usage-view';
import type { SessionUsage } from '@/lib/backend-api';
import { SlashCommandSuggestions } from '@/components/dashboard/slash-command-suggestions';
import { QueuedMessagesBar, type QueuedMessageItem } from '@/components/dashboard/queue-status';
import { applySlashCommandSelection, commandInsertText } from '@/lib/slash-command-utils';
import { planModeOf } from '@/lib/session-modes';
import { shouldShowStopButton } from '@/lib/chat-composer';
import { composeOutgoingMessage, referencedTaskIds } from '@/lib/composer-references';
import { getBackendAPI, type ReferenceKind } from '@/lib/backend-api';
import { useReferenceContexts } from '@/lib/hooks/use-reference-contexts';
import { parseUserMessage, userMessageBody } from '@/lib/user-message-parts';
import { getDesktopConfig } from '@/lib/runtime-config';
import { comboInline, getShortcutCombo, matchesShortcut } from '@/lib/desktop-shortcuts';
import { folderPathToMention } from '@/lib/chat-drop';
import { collectComposerPaste } from '@/lib/chat-paste';
import { FolderRefChip } from '@/components/folder-ref-chip';
import { AnnotationChips } from '@/components/dashboard/annotation-chips';
import { ComposerTray, type TrayItem } from '@/components/composer-tray';
import { useChatAnnotations } from '@/lib/hooks/use-chat-annotations';
import {
  appendAnnotations,
  createAnnotation,
  type AnnotationSubject,
  type ChatAnnotation,
} from '@/lib/chat-annotations';
import { getDesktopShellBridge } from '@/lib/desktop-shell';
import { isEditableTarget } from '@/lib/editable-target';
import { uploadAttachment, type ChatUploadedAttachment } from '@/lib/attachment-upload';
import type { FirstSend } from '@/lib/first-send';

/** Imperative surface a parent drives via `ref` — focus, the drag-drop entry
 * points (the mid-panel owns the drop zone; the composer owns the attachment +
 * draft state the drop feeds), and the transcript selection menu's annotations. */
export interface ChatInputHandle {
  focus: (options?: FocusOptions) => void;
  /** Queue local files for upload (dropped files / a web-dropped folder's contents). */
  addFiles: (files: File[]) => void;
  /** Add desktop-dropped folders as `@path/` reference chips (absolute paths in). */
  addFolderRefs: (paths: string[]) => void;
  /** Add a reference or file dragged out of a chat, after the draft. */
  addMention: (text: string) => void;
  /** Add a passage selected in the transcript; returns the annotation's id. */
  addAnnotation: (quote: string, subject?: AnnotationSubject) => string;
  /**
   * Set the comment on an annotation added above. With `send`, the message
   * (draft + every annotation) goes out at once, if the composer could send it.
   */
  commentAnnotation: (id: string, comment: string, options?: { send?: boolean }) => void;
}

function loadReference(kind: ReferenceKind, id: string) {
  return getBackendAPI().getReference(kind, id);
}

/** One picked file: local preview immediately (thumbnail for images, a chip
 * for other files), server id once the eager upload completes. */
interface PendingUpload {
  key: string;
  previewUrl: string;
  file: File;
  isImage: boolean;
  uploading: boolean;
  failed: boolean;
  meta?: ChatUploadedAttachment;
}

/** Mirrors the backend's published cap (`MAX_ATTACHMENTS_PER_MESSAGE` in
 * `vicoa-backend/src/backend/models.py`); shared with the new-session prompt. */
export const MAX_ATTACHMENTS_PER_MESSAGE = 5;

/** Client-side size guard, matching the backend `MAX_UPLOAD_BYTES` (25MB). */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

interface SendToSession {
  instanceId?: string | null;
  onSendMessage: (message: string, attachments?: ChatUploadedAttachment[]) => void;
  // Called on send with the tasks the message referenced, so the parent can
  // note this session in their activity (`recordReferences`). It owns the
  // instance id the call needs. A reference never files the session under a
  // task or moves the task's status.
  onReferenceTasks?: (taskIds: string[]) => void;
  onFirstSend?: undefined;
  onDraft?: undefined;
  shownAsSent?: undefined;
  draftKey?: undefined;
}

interface SendToUnimportedSession {
  draftKey: string;
  /** What was written stays until this resolves to true. */
  onFirstSend: (send: FirstSend) => Promise<boolean>;
  /** Called once there is something to send, and again whenever the text or this
   *  function changes. */
  onDraft?: () => void;
  /** What was written is in the chat already: the composer reads empty until
   *  the send succeeds, and has it back if the send fails. */
  shownAsSent?: boolean;
  instanceId?: undefined;
  onSendMessage?: undefined;
  onReferenceTasks?: undefined;
}

type ChatInputProps = ComposerProps & (SendToSession | SendToUnimportedSession);

interface ComposerProps {
  canSendMessage: boolean;
  isSending: boolean;
  permissionMode?: string | null;
  pendingPermissionMode?: PermissionModeValue | null;
  onPermissionModeChange?: (mode: PermissionModeValue) => void;
  showControlSettings?: boolean;
  /**
   * Show the session config chips without letting them change anything —
   * someone else's session (collaboration §8.2). Pair with no change handlers.
   */
  controlSettingsReadOnly?: boolean;
  onInterrupt?: () => void;
  // True while a turn is running. Turns the send button into a Stop square
  // (as long as the composer is empty) so stopping is one tap on the control
  // the thumb is already on.
  agentActive?: boolean;
  stopping?: boolean;
  agentType?: AgentType;
  // The agent whose `/` commands to offer (`commandAgentId`). `agentType` would
  // offer Claude's to every agent it collapses.
  commandAgent: string;
  // Catalog agent id (`session_config.agent`, e.g. 'copilot') for the usage
  // indicator's out-of-band rate-limit refresh — `agentType` collapses ACP
  // agents to 'claude', which would ask the daemon for the wrong account.
  usageProviderId?: string | null;
  projectPath?: string;
  // Machine the project lives on. Lets `@` mentions read the live daemon index
  // instead of the CLI-synced DB copy; null falls back to the DB.
  machineId?: string | null;
  sessionPermissionModes?: { value: string; label: string }[];
  sessionOpencodeModes?: { value: string; label: string }[];
  opencodeAgentMode?: string | null;
  pendingOpencodeAgentMode?: OpencodeAgentModeValue | null;
  onOpencodeAgentModeChange?: (mode: OpencodeAgentModeValue) => void;
  placeholder?: string;
  disabled?: boolean;
  nextAgent?: PickerAgent | null;
  /** Left out, only `nextAgent` is offered. */
  agents?: readonly PickerAgent[];
  missingAgents?: readonly { id: string; label: string }[];
  onSetUpAgent?: (agentId: string) => void;
  onPickRun?: (pick: RunPick) => void;
  runPending?: boolean;
  /** Like `controlSettingsReadOnly`, for the agent, model and effort. */
  runReadOnly?: boolean;
  onRetrieveQueued?: (messageId: string) => void;
  // Live context-window + rate-limit usage (Claude + Codex). Shown as a small
  // ring + popover next to the config chips; omit/null hides it.
  usage?: SessionUsage | null;
  // Not-yet-sent messages the agent will consume in order, oldest → newest.
  // Rendered as a stack attached to the top of the input; empty hides it.
  queuedItems?: QueuedMessageItem[];
  // The session's agent can take a queued message mid-turn (catalog
  // `supports_steer`); shows the Steer button on each queued row.
  canSteer?: boolean;
  // Enable the `#` picker over the user's sessions, tasks and automations.
  referencesEnabled?: boolean;
  /** What `/new`, `/fork` and `/rename` do; without one its command isn't
   *  offered. Keep them stable: the command list is rebuilt when they change. */
  onNewSession?: () => void;
  /** What `/new` says it does, where it isn't a session in this project. */
  newSessionHint?: string;
  onForkSession?: () => void;
  onRenameSession?: () => void;
  /** The window's keys and pastes with no target come here (⌘L, a pasted
   *  screenshot). False for a composer beside the one in use, so only one
   *  of several on screen answers. */
  windowInputs?: boolean;
}

export type PermissionModeValue = 'default' | 'plan' | 'acceptEdits' | 'bypassPermissions' | 'auto';
export type OpencodeAgentModeValue = 'build' | 'plan';

const opencodeAgentModes: { value: OpencodeAgentModeValue; label: string }[] = [
  { value: 'build', label: 'Build' },
  { value: 'plan', label: 'Plan' },
];

export const ChatInput = memo(forwardRef<ChatInputHandle, ChatInputProps>(function ChatInput({
  canSendMessage,
  onSendMessage,
  onFirstSend,
  onDraft,
  shownAsSent = false,
  draftKey,
  isSending,
  permissionMode,
  pendingPermissionMode,
  onPermissionModeChange,
  showControlSettings = true,
  controlSettingsReadOnly = false,
  onInterrupt,
  agentActive = false,
  stopping = false,
  instanceId = null,
  agentType = 'claude',
  commandAgent,
  usageProviderId = null,
  projectPath,
  machineId = null,
  sessionPermissionModes,
  sessionOpencodeModes,
  opencodeAgentMode,
  pendingOpencodeAgentMode,
  onOpencodeAgentModeChange,
  placeholder,
  disabled = false,
  nextAgent,
  agents,
  missingAgents,
  onSetUpAgent,
  onPickRun,
  runPending = false,
  runReadOnly = false,
  onRetrieveQueued,
  usage = null,
  queuedItems = [],
  canSteer = false,
  referencesEnabled = false,
  onReferenceTasks,
  onNewSession,
  newSessionHint,
  onForkSession,
  onRenameSession,
  windowInputs = true,
}: ChatInputProps, ref) {
  const draftId = instanceId ?? draftKey ?? null;
  const { draft: message, setDraft: setMessage, clearDraft } = useMessageDraft({
    instanceId: draftId,
    debounceMs: 500,
    onError: (error) => console.error('Message draft storage error:', error),
  });

  // Fetch slash commands + skills (defaults + the machine's installed set,
  // live from the daemon when available, else the CLI-synced DB copy).
  const { commands: agentCommands, refetch: refetchSlashCommands } = useSlashCommands({
    agentType: commandAgent,
    machineId,
    projectPath,
  });

  const textareaRef = useRef<ChipTextareaHandle>(null);
  const isOpencodeAgent = agentType === 'opencode';
  // Claude and Codex both surface skills (Claude via ~/.claude/skills, Codex
  // via ~/.agents & ~/.codex/skills) alongside commands through the slash
  // trigger. Drives the Add-to-chat menu's label.
  const hasSkills = commandAgent === 'claude' || commandAgent === 'opencode' || commandAgent === 'codex';
  // Live rate-limit refresh for the providers the daemon can read a credential
  // for (Claude, Codex, Copilot — see lib/provider-usage.ts). Others keep the
  // in-band windows their wrapper stamps, if any.
  const usageFetchLimits = useMemo(() => {
    const provider = usageProviderId ?? agentType;
    if (!providerHasUsageFetcher(provider) || !machineId) return undefined;
    return () => fetchProviderUsageWindows(machineId, provider);
  }, [usageProviderId, agentType, machineId]);
  const usageRef = useRef<ChatUsageHandle>(null);

  const permissionModes = isOpencodeAgent ? undefined : sessionPermissionModes;
  const opencodeModes = isOpencodeAgent ? (sessionOpencodeModes ?? opencodeAgentModes) : undefined;
  // The lists hold plain strings: ACP agents name their own modes.
  const changePermissionMode = onPermissionModeChange as ((mode: string) => void) | undefined;
  const changeOpencodeMode = onOpencodeAgentModeChange as ((mode: string) => void) | undefined;
  const chipsWork = showControlSettings && !controlSettingsReadOnly;
  const canPickRun = showControlSettings && !runReadOnly && !!onPickRun;
  const canPickModel = canPickRun && !!nextAgent?.models.length;
  const canPickEffort = canPickRun && !!nextAgent?.efforts.length;
  const canPickPermission = chipsWork && !!changePermissionMode && !!permissionModes?.length;
  const canPickOpencodeMode = chipsWork && !!changeOpencodeMode && !!opencodeModes?.length;
  const planMode = canPickPermission ? planModeOf(permissionModes?.map(({ value }) => value)) : null;
  const opencodePlanMode = canPickOpencodeMode ? planModeOf(opencodeModes?.map(({ value }) => value)) : null;
  const canShowUsage = !!usageFetchLimits || deriveUsageView(usage).hasAnything;
  const appCommandTargets = useMemo<AppCommandTargets>(
    () => ({
      model: canPickModel,
      effort: canPickEffort,
      permissions: canPickPermission || canPickOpencodeMode,
      plan: planMode
        ? () => changePermissionMode?.(planMode)
        : opencodePlanMode
          ? () => changeOpencodeMode?.(opencodePlanMode)
          : undefined,
      usage: canShowUsage ? () => usageRef.current?.show() : undefined,
      new: onNewSession,
      fork: onForkSession,
      rename: onRenameSession,
    }),
    [
      canPickModel, canPickEffort, canPickPermission, canPickOpencodeMode, planMode, opencodePlanMode,
      canShowUsage, changePermissionMode, changeOpencodeMode, onNewSession, onForkSession, onRenameSession,
    ],
  );
  const { commands: offeredCommands, runCommand, runTypedCommand, chipControls } = useAppCommands({
    agentType: commandAgent,
    commands: agentCommands,
    targets: appCommandTargets,
    value: message,
    onChange: setMessage,
    fieldRef: textareaRef,
  });
  const slashCommands = useMemo(
    () =>
      newSessionHint
        ? offeredCommands.map((command) =>
            command.action === 'new' ? { ...command, description: newSessionHint } : command,
          )
        : offeredCommands,
    [offeredCommands, newSessionHint],
  );
  // The trigger list the field advertises, so `#` is discoverable from the
  // same place `@` and `/` are. Callers that pass their own copy (the
  // closed-session / offline hints) win.
  const effectivePlaceholder =
    placeholder ??
    (referencesEnabled
      ? 'Type messages, @files, #sessions or tasks, /skills or commands'
      : 'Type messages, @files, /skills or commands');

  // Bumped by the Add-to-chat "+" menu's "Mention files" action to make the
  // MentionTextarea insert "@" and open the file panel.
  const [mentionSignal, setMentionSignal] = useState(0);
  // Same, for the menu's "Reference a session or task" row and "#".
  const [referenceSignal, setReferenceSignal] = useState(0);

  const { remember: handleReferencePick, referencesFor } = useReferenceContexts(message, loadReference);

  // Image attachments for the next message — eagerly uploaded on pick so the
  // ids are ready at send time. Previews are object URLs of the picked files.
  const [pendingUploads, setPendingUploads] = useState<PendingUpload[]>([]);
  const pendingUploadsRef = useRef<PendingUpload[]>([]);
  pendingUploadsRef.current = pendingUploads;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const hasReadyAttachments = pendingUploads.some(u => u.meta || onFirstSend);
  const hasUploadingAttachments = pendingUploads.some(u => u.uploading);

  // Pending folder references (absolute paths) shown as chips — desktop "Add
  // folder" + desktop folder-drops. Not attachments: they carry no bytes and
  // are expanded to `@path/` text at send time. Deduped by path.
  const [pendingFolderRefs, setPendingFolderRefs] = useState<string[]>([]);
  const pendingFolderRefsRef = useRef<string[]>([]);
  pendingFolderRefsRef.current = pendingFolderRefs;

  // Transcript passages picked with "Add to chat" (lib/chat-annotations.ts),
  // kept per session like the draft and folded under the message on send.
  const {
    annotations,
    add: addAnnotationItem,
    updateComment: updateAnnotationComment,
    remove: removeAnnotation,
    clear: clearAnnotations,
  } = useChatAnnotations(draftId);
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;

  // Anything the user could send right now — text, a finished upload, a
  // folder, or an annotation.
  const hasComposerContent =
    !!message.trim() || hasReadyAttachments || pendingFolderRefs.length > 0 || annotations.length > 0;
  useEffect(() => {
    if (hasComposerContent) onDraft?.();
  }, [hasComposerContent, message, onDraft]);
  const showStopButton = shouldShowStopButton({
    canInterrupt: !!onInterrupt,
    agentActive,
    hasComposerContent,
    disabled,
  });
  const stopLabel = stopping ? 'Stopping' : 'Stop current task';

  // Revoke any leftover preview object URLs on unmount.
  useEffect(() => () => {
    pendingUploadsRef.current.forEach(u => URL.revokeObjectURL(u.previewUrl));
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

  const uploadPick = useCallback(async (key: string, file: File) => {
    if (!instanceId) return;
    setPendingUploads(prev => prev.map(u =>
      u.key === key ? { ...u, uploading: true, failed: false } : u
    ));
    try {
      const meta = await uploadAttachment(instanceId, file);
      setPendingUploads(prev => prev.map(u =>
        u.key === key ? { ...u, uploading: false, meta } : u
      ));
    } catch (error) {
      console.error('Attachment upload failed:', error);
      setPendingUploads(prev => prev.map(u =>
        u.key === key ? { ...u, uploading: false, failed: true } : u
      ));
    }
  }, [instanceId]);

  const focusTextarea = useCallback(() => {
    textareaRef.current?.focus();
  }, []);

  // Shared by the file picker and drag-drop: apply the count + size caps, then
  // eagerly upload each accepted file. Rejected picks flash the reason.
  const addFilesToPending = useCallback((picked: File[]) => {
    if (picked.length === 0) return;
    const room = MAX_ATTACHMENTS_PER_MESSAGE - pendingUploadsRef.current.length;
    if (room <= 0) {
      flashAttachmentError(`You can attach up to ${MAX_ATTACHMENTS_PER_MESSAGE} files per message.`);
      return;
    }
    const withinSize = picked.filter(file => file.size <= MAX_ATTACHMENT_BYTES);
    const selected = withinSize.slice(0, room);
    if (withinSize.length < picked.length) {
      flashAttachmentError(`Files over ${MAX_ATTACHMENT_BYTES / (1024 * 1024)}MB were skipped.`);
    } else if (selected.length < picked.length) {
      flashAttachmentError(`Only ${MAX_ATTACHMENTS_PER_MESSAGE} files can be attached per message.`);
    }
    for (const file of selected) {
      const key = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setPendingUploads(prev => [...prev, {
        key,
        file,
        previewUrl: URL.createObjectURL(file),
        isImage: file.type.startsWith('image/'),
        uploading: false,
        failed: false,
      }]);
      void uploadPick(key, file);
    }
  }, [uploadPick, flashAttachmentError]);

  const handleFilesSelected = useCallback((files: FileList | null) => {
    if (files) addFilesToPending(Array.from(files));
    // Allow re-picking the same file later.
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, [addFilesToPending]);

  // Ctrl/⌘+V of a screenshot attaches it, through the same caps and the same
  // eager upload as the picker. A clipboard carrying text still pastes text —
  // `collectComposerPaste` owns that call; here we only honour its verdict.
  const handlePaste = useCallback((event: ClipboardEvent) => {
    const { files, handled } = collectComposerPaste(event.clipboardData);
    if (!handled) return;
    event.preventDefault();
    addFilesToPending(files);
  }, [addFilesToPending]);

  // The screenshot was taken in another app, so the user comes back to a window
  // where nothing is focused and hits paste. Catch that at the document level
  // and route it to the composer — but never over a field that takes typing
  // (the terminal's helper textarea, a search box), and never over a paste some
  // other handler already consumed.
  const pasteAcceptEnabled = windowInputs && !disabled && canSendMessage && !isSending;
  useEffect(() => {
    if (!pasteAcceptEnabled) return;
    const onDocumentPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || isEditableTarget(event.target)) return;
      const { files, handled } = collectComposerPaste(event.clipboardData);
      if (!handled) return;
      event.preventDefault();
      addFilesToPending(files);
      focusTextarea();
    };
    document.addEventListener('paste', onDocumentPaste);
    return () => document.removeEventListener('paste', onDocumentPaste);
  }, [pasteAcceptEnabled, addFilesToPending, focusTextarea]);

  // "Add folder" / desktop folder-drop: add the folder(s) as chips (deduped by
  // absolute path). They become `@path/` text in `handleSendMessage`.
  const addFolderRefs = useCallback((absPaths: string[]) => {
    if (absPaths.length === 0) return;
    setPendingFolderRefs((prev) => {
      const next = [...prev];
      for (const p of absPaths) if (!next.includes(p)) next.push(p);
      return next;
    });
    requestAnimationFrame(() => focusTextarea());
  }, [focusTextarea]);

  const removeFolderRef = useCallback((path: string) => {
    setPendingFolderRefs((prev) => prev.filter((p) => p !== path));
  }, []);

  const removeUpload = useCallback((key: string) => {
    setPendingUploads(prev => {
      const target = prev.find(u => u.key === key);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter(u => u.key !== key);
    });
  }, []);

  // Slash command state
  const slashMenu = useSlashMenu({ value: message, commands: slashCommands, refetch: refetchSlashCommands });
  const { track: trackSlashWord, close: closeSlashMenu } = slashMenu;
  const commandListRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  // Caret at which the slash menu is anchored (the "/word" the query came from),
  // captured on the last change so selection can replace the right word even if
  // the textarea lost focus (a click on a suggestion blurs it). A live
  // `selectionStart` is preferred when the field is still focused.
  const slashCaretRef = useRef(0);
  const currentCaret = useCallback(
    () => textareaRef.current?.selectionStart ?? slashCaretRef.current,
    [],
  );

  // ⌘L focuses the chat input (desktop only; rebindable in Settings →
  // Keyboard shortcuts). Capture phase so a focused terminal can't eat it.
  // `showFocusHint` gates the placeholder-side hint to desktop, set
  // post-mount so the SSR pass stays consistent.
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

  const handleMessageChange = useCallback((value: string) => {
    setMessage(value);

    // Slash-command menu: caret-aware so it also fires when a "/command" word is
    // typed mid-draft, and filters by that word alone (not the whole remainder),
    // so an existing draft or a typed argument no longer suppresses it.
    const caret = textareaRef.current?.selectionStart ?? value.length;
    slashCaretRef.current = caret;
    trackSlashWord(value, caret);
  }, [setMessage, trackSlashWord]);

  const handleMentionOpenChange = useCallback((open: boolean) => {
    if (open) closeSlashMenu();
  }, [closeSlashMenu]);

  // Add-to-chat "+" → "Mention files": let MentionTextarea insert "@" and open
  // the file panel. Hide the slash panel first so the two never overlap.
  const handleInsertMention = useCallback(() => {
    closeSlashMenu();
    setMentionSignal((n) => n + 1);
  }, [closeSlashMenu]);

  // Add-to-chat "+" → "Reference a session or task": the same trick with "#".
  const handleInsertReference = useCallback(() => {
    closeSlashMenu();
    setReferenceSignal((n) => n + 1);
  }, [closeSlashMenu]);

  // Add-to-chat "+" → "Add folder": desktop only. Opens the native OS folder
  // picker and inserts the chosen folder as an @path/ reference (project-
  // relative when inside the project) — no upload. Hidden on web, where the
  // browser can't hand a real filesystem path to the page.
  const handleInsertFolder = useCallback(() => {
    const bridge = getDesktopShellBridge();
    if (!bridge) return;
    closeSlashMenu();
    void bridge.pickFolder().then((path) => {
      if (path) addFolderRefs([path]);
    });
  }, [addFolderRefs, closeSlashMenu]);

  // Add-to-chat "+" → "Skills or Commands": insert "/" and surface the full
  // command list (mirrors the mobile sheet). Empty draft → "/"; an existing
  // draft is preserved after a separating space, with the cursor parked right
  // after the "/" so the next keystroke filters by command name.
  const handleInsertSlash = useCallback(() => {
    const existing = message;
    const next = existing.trim().length === 0 ? '/' : `/ ${existing}`;
    setMessage(next);
    // Caret parks right after the "/" (before any preserved draft), so the next
    // keystroke filters the command word — matching where the menu is anchored.
    slashCaretRef.current = 1;
    trackSlashWord(next, 1);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(1, 1);
      }
    });
  }, [message, setMessage, trackSlashWord]);

  const sendFirst = useCallback((outgoing: string, taskIds: string[]) => {
    const files = pendingUploadsRef.current.map(u => u.file);
    void onFirstSend?.({ message: outgoing, files, taskIds }).then((sent) => {
      if (!sent) return;
      clearDraft();
      clearAnnotations();
    });
  }, [onFirstSend, clearDraft, clearAnnotations]);

  // `pendingAnnotations` is passed in rather than read here so a comment set in
  // the same tick as the send (the selection menu's ⌘⏎) is in the message.
  const sendComposer = useCallback((pendingAnnotations: ChatAnnotation[]) => {
    const trimmed = message.trim();
    const readyAttachments = pendingUploadsRef.current.filter(u => u.meta || onFirstSend);
    const folderRefs = pendingFolderRefsRef.current;
    // Text, an uploaded image, a folder reference or an annotation; never
    // mid-upload (the pending id would be silently dropped from the message).
    if ((!trimmed && readyAttachments.length === 0 && folderRefs.length === 0 && pendingAnnotations.length === 0) ||
        pendingUploadsRef.current.some(u => u.uploading)) {
      return;
    }
    // Folder chips expand to `@path/` text, appended after the typed message.
    const folderText = folderRefs
      .map((p) => `@${folderPathToMention(p, projectPath)}`)
      .join(' ');
    const refs = referencesFor(trimmed);
    const outgoing = composeOutgoingMessage(
      appendAnnotations([trimmed, folderText].filter(Boolean).join(' '), pendingAnnotations),
      refs,
    );
    // Each referenced task notes this session in its activity. Nothing more:
    // naming a task in a message is not starting work on it.
    const taskIds = referencedTaskIds(refs);
    if (onFirstSend) {
      sendFirst(outgoing, taskIds);
      return;
    }
    if (taskIds.length > 0) onReferenceTasks?.(taskIds);
    onSendMessage?.(outgoing, readyAttachments.map(u => u.meta!));
    readyAttachments.forEach(u => URL.revokeObjectURL(u.previewUrl));
    // Failed picks stay in the strip for retry/removal.
    setPendingUploads(prev => prev.filter(u => !u.meta));
    setPendingFolderRefs([]);
    clearAnnotations();
    clearDraft();
    // Use requestAnimationFrame to ensure focus happens after all DOM updates
    requestAnimationFrame(() => {
      focusTextarea();
    });
  }, [message, projectPath, referencesFor, onReferenceTasks, onSendMessage, onFirstSend, sendFirst, clearAnnotations, clearDraft, focusTextarea]);

  const handleSendMessage = useCallback(() => {
    if (runTypedCommand()) return;
    sendComposer(annotationsRef.current);
  }, [runTypedCommand, sendComposer]);

  // The same gate the Send button applies, for sends that don't go through it.
  const canSendNow = !disabled && canSendMessage && !isSending;

  // Imperative surface for parents: drag-drop and the transcript's selection
  // menu feed the composer through this.
  useImperativeHandle(ref, () => ({
    focus: () => textareaRef.current?.focus(),
    addFiles: (files: File[]) => addFilesToPending(files),
    addFolderRefs: (paths: string[]) => addFolderRefs(paths),
    addMention: (text: string) => {
      if (textareaRef.current && !disabled) appendMention(textareaRef.current, text);
    },
    addAnnotation: (quote: string, subject?: AnnotationSubject) => {
      const annotation = createAnnotation(quote, '', subject);
      addAnnotationItem(annotation);
      return annotation.id;
    },
    commentAnnotation: (id: string, comment: string, options?: { send?: boolean }) => {
      const trimmed = comment.trim();
      if (trimmed) updateAnnotationComment(id, trimmed);
      if (!options?.send || !canSendNow) return;
      sendComposer(annotationsRef.current.map((a) => (a.id === id ? { ...a, comment: trimmed } : a)));
    },
  }), [addFilesToPending, addFolderRefs, addAnnotationItem, updateAnnotationComment, canSendNow, sendComposer, disabled]);

  // Add-to-chat "+" → "Add files": open the system file picker. Deferred a
  // frame so the dropdown closes before the (focus-stealing) dialog opens.
  const handleAddFiles = useCallback(() => {
    requestAnimationFrame(() => fileInputRef.current?.click());
  }, []);

  // ---- Plugin composer bridge (Tier 1) ----------------------------------
  // The narrowed handle a plugin action gets: insert text at the caret, or open
  // one of the built-in pickers. Nothing here exposes composer internals.
  const insertAtCaret = useCallback(
    (text: string) => {
      const el = textareaRef.current;
      if (el) el.replaceRange(el.selectionStart, el.selectionEnd, text);
      else setMessage(`${message}${text}`);
    },
    [message, setMessage],
  );

  const openComposerPanel = useCallback(
    (panel: 'mention' | 'commands' | 'files' | 'folder') => {
      if (panel === 'mention') handleInsertMention();
      else if (panel === 'commands') handleInsertSlash();
      else if (panel === 'files') handleAddFiles();
      else if (panel === 'folder') handleInsertFolder();
    },
    [handleInsertMention, handleInsertSlash, handleAddFiles, handleInsertFolder],
  );

  const composerCtx = useMemo<ComposerContext>(
    () => ({
      instanceId,
      machineId,
      cwd: projectPath ?? null,
      agentType,
      insertText: insertAtCaret,
      openPanel: openComposerPanel,
    }),
    [instanceId, machineId, projectPath, agentType, insertAtCaret, openComposerPanel],
  );
  const pluginMenuItems = usePluginComposerMenuItems(composerCtx);

  const pickCommand = useCallback((cmd: SlashCommand) => {
    closeSlashMenu();
    if (cmd.action) {
      runCommand(cmd.action, currentCaret());
      return;
    }
    const { value: next, cursor } = applySlashCommandSelection(message, commandInsertText(cmd), currentCaret());
    setMessage(next);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) { el.focus(); el.setSelectionRange(cursor, cursor); }
    });
  }, [message, setMessage, currentCaret, closeSlashMenu, runCommand]);

  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    // Handle slash command navigation
    if (slashMenu.open) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        slashMenu.move(1);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        slashMenu.move(-1);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        const cmd = slashMenu.matches[slashMenu.selectedIndex];
        if (cmd) pickCommand(cmd);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        // Enter sends the selected command immediately — together with any
        // preserved draft so content is never dropped.
        e.preventDefault();
        const cmd = slashMenu.matches[slashMenu.selectedIndex];
        if (cmd?.action) {
          pickCommand(cmd);
        } else if (cmd) {
          const toSend = applySlashCommandSelection(message, commandInsertText(cmd), currentCaret()).value.trim();
          if (onFirstSend) {
            sendFirst(toSend, []);
          } else {
            onSendMessage?.(toSend);
            clearDraft();
          }
          closeSlashMenu();
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeSlashMenu();
        return;
      }
    }

    // Esc just drops focus out of the composer — it never stops the running
    // turn (that's the Stop button's job). Blurring makes the page-level
    // shortcuts (peek chat, file search, archive…) — which ignore keys while a
    // text field is focused — reachable without reaching for the mouse. (The
    // slash and mention dropdowns claim Esc first, above and inside
    // MentionTextarea respectively.)
    if (e.key === 'Escape') {
      e.preventDefault();
      textareaRef.current?.blur();
      return;
    }

    // Regular enter to send (mention dropdown's Enter is handled inside MentionTextarea)
    if (e.key === 'Enter' && !e.shiftKey && !slashMenu.open) {
      e.preventDefault();
      handleSendMessage();
    }
  }, [handleSendMessage, pickCommand, slashMenu, onSendMessage, onFirstSend, sendFirst, clearDraft, message, setMessage, currentCaret]);

  // Scroll selected command into view on keyboard navigation
  useEffect(() => {
    if (slashMenu.open && commandListRef.current) {
      const selectedElement = commandListRef.current.children[slashMenu.selectedIndex] as HTMLElement;
      if (selectedElement) {
        selectedElement.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
  }, [slashMenu.selectedIndex, slashMenu.open]);

  // Document-level Escape key handler to close slash dropdown
  useEffect(() => {
    if (!slashMenu.wordOpen) return;
    const handleEscapeKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeSlashMenu();
      }
    };
    document.addEventListener('keydown', handleEscapeKey);
    return () => document.removeEventListener('keydown', handleEscapeKey);
  }, [slashMenu.wordOpen, closeSlashMenu]);

  // Click-outside handler to close slash dropdown
  useEffect(() => {
    if (!slashMenu.wordOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        closeSlashMenu();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [slashMenu.wordOpen, closeSlashMenu]);

  const trayItems: TrayItem[] = [
    ...(annotations.length > 0
      ? [
          {
            key: 'quotes',
            wide: true,
            node: (
              <AnnotationChips
                annotations={annotations}
                onUpdateComment={updateAnnotationComment}
                onRemove={removeAnnotation}
                onClear={clearAnnotations}
              />
            ),
          },
        ]
      : []),
    ...pendingFolderRefs.map((path) => ({
      key: `folder:${path}`,
      node: <FolderRefChip path={path} onRemove={() => removeFolderRef(path)} />,
    })),
    ...pendingUploads.map((upload) => ({
      key: upload.key,
      node: (
        <div className="motion-swap-in relative">
          <button
            type="button"
            onClick={upload.failed ? () => uploadPick(upload.key, upload.file) : undefined}
            className={`block rounded-lg overflow-hidden ${upload.failed ? 'cursor-pointer' : 'cursor-default'}`}
            title={upload.failed ? 'Upload failed — click to retry' : upload.file.name}
          >
            {upload.isImage ? (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={upload.previewUrl}
                  alt={upload.file.name}
                  className={`w-14 h-14 object-cover ${upload.failed ? 'opacity-40' : ''}`}
                />
                {(upload.uploading || upload.failed) && (
                  <span className="absolute inset-0 flex items-center justify-center bg-black/40 rounded-lg">
                    <RefreshCw className={`w-4 h-4 text-white ${upload.uploading ? 'animate-spin' : ''}`} />
                  </span>
                )}
              </>
            ) : (
              <span
                className={`flex items-center gap-2 h-14 w-40 px-3 rounded-lg border border-border bg-muted-foreground/5 ${upload.failed ? 'opacity-60' : ''}`}
              >
                <RefreshCw
                  className={`w-4 h-4 flex-shrink-0 text-muted-foreground ${upload.uploading ? 'animate-spin' : ''} ${!upload.uploading && !upload.failed ? 'hidden' : ''}`}
                />
                {!upload.uploading && !upload.failed && (
                  <FileIcon className="w-4 h-4 flex-shrink-0 text-muted-foreground" />
                )}
                <span className="flex min-w-0 flex-col text-left">
                  <span className="truncate text-[11px] font-medium">{upload.file.name}</span>
                  <span className="text-[10px] text-muted-foreground">{formatFileSize(upload.file.size)}</span>
                </span>
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => removeUpload(upload.key)}
            className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-background border border-border flex items-center justify-center hover:bg-accent"
            title="Remove attachment"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      ),
    })),
  ];

  // When messages are queued they render as a stack glued to the top of the
  // input; the input then squares its top corners so the two read as one piece.
  const queued = instanceId && queuedItems.length > 0 ? queuedItems : null;

  const sendIcon = isSending || (showStopButton && stopping) ? 'busy' : showStopButton ? 'stop' : 'send';

  return (
    <div className="w-full">
      <CollapseOf value={queued}>
        {(items) => (
          <QueuedMessagesBar
            instanceId={instanceId ?? ''}
            items={items}
            canSteer={canSteer}
            onRetrieve={(text, id) => {
              onRetrieveQueued?.(id);
              // Append below any in-progress draft so it's never clobbered. The
              // chips in the text bring their reference details back.
              const body = userMessageBody(text);
              setMessage(message && body ? `${message}\n${body}` : message || body);
              for (const passage of parseUserMessage(text).passages) {
                const annotation = createAnnotation(passage.quote);
                addAnnotationItem(annotation);
                if (passage.comment) updateAnnotationComment(annotation.id, passage.comment);
              }
              focusTextarea();
            }}
          />
        )}
      </CollapseOf>
      <div
        ref={containerRef}
        className="w-full bg-composer border border-border/50 rounded-3xl px-4 py-3 relative font-mono shadow-sm"
      >
      {/* Slash command suggestions */}
      {slashMenu.open && (
        <SlashCommandSuggestions
          commands={slashMenu.matches}
          selectedIndex={slashMenu.selectedIndex}
          listRef={commandListRef}
          onSelect={pickCommand}
          onHover={slashMenu.select}
        />
      )}

      {/* Rejected-pick notice (too large / too many) */}
      {attachmentError && (
        <div key={attachmentError} className="motion-shake mb-2 text-[11px] text-destructive">
          {attachmentError}
        </div>
      )}

      <ComposerTray items={shownAsSent ? [] : trayItems} />

      {/* Hidden file picker for the "Add files" action (all types; the backend
          enforces the blocklist and size cap) */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => handleFilesSelected(e.target.files)}
      />

      {/* Input field row */}
      <div className="flex items-center gap-2 w-full mb-0.5">
        <div className="flex-1 relative group/chatinput">
          {/* Right-aligned placeholder-side hint; gone once focused/typing. */}
          {showFocusHint && !message && (
            <span className="pointer-events-none absolute right-2 top-[18px] -translate-y-1/2 text-xs text-muted-foreground/40 group-focus-within/chatinput:hidden">
              {comboInline(getShortcutCombo('focus-chat'))} to focus
            </span>
          )}
          <MentionTextarea
            ref={textareaRef}
            value={shownAsSent ? '' : message}
            onChange={handleMessageChange}
            projectPath={projectPath}
            machineId={machineId}
            mentionsEnabled={!!projectPath}
            referencesEnabled={referencesEnabled}
            referenceExcludeSessionId={instanceId}
            onReferencePick={handleReferencePick}
            onMentionOpenChange={handleMentionOpenChange}
            placeholder={effectivePlaceholder}
            disabled={disabled || !canSendMessage || isSending}
            openMentionSignal={mentionSignal}
            openReferenceSignal={referenceSignal}
            className="custom-scrollbar max-h-32 min-h-9 w-full overflow-y-auto bg-transparent px-2 py-1.5 text-sm leading-6"
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
          />
        </div>
      </div>

      {/* Control buttons and send button row */}
      <div className="flex items-center justify-between w-full">
        {/* Left control buttons */}
        <div className="flex items-center gap-1">
          {/* Add-to-chat ("+") — always available so @files / commands are one
              tap away regardless of agent. */}
          <AddToChatMenu
            onAddFiles={handleAddFiles}
            onAddFolder={getDesktopShellBridge() ? handleInsertFolder : undefined}
            onMentionFiles={handleInsertMention}
            onReference={referencesEnabled ? handleInsertReference : undefined}
            onCommands={handleInsertSlash}
            hasSkills={hasSkills}
            disabled={disabled || !canSendMessage}
            extraItems={pluginMenuItems}
          />

          {showControlSettings && (
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {nextAgent && (runReadOnly || onPickRun) && (
                <AgentModelPicker
                  current={nextAgent}
                  agents={agents ?? [nextAgent]}
                  onPick={(pick) => onPickRun?.(pick)}
                  missingAgents={missingAgents}
                  onSetUpAgent={onSetUpAgent}
                  busy={runPending}
                  disabled={disabled}
                  readOnly={runReadOnly}
                  control={chipControls.picker}
                />
              )}
              <SessionModeChip
                disabled={disabled}
                readOnly={controlSettingsReadOnly}
                permissionModes={permissionModes}
                currentPermissionMode={permissionMode}
                pendingPermissionMode={pendingPermissionMode}
                onPermissionModeChange={changePermissionMode}
                opencodeModes={opencodeModes}
                currentOpencodeMode={opencodeAgentMode}
                pendingOpencodeMode={pendingOpencodeAgentMode}
                onOpencodeMode={changeOpencodeMode}
                control={chipControls.permissions}
              />
            </div>
          )}

          {/* Context-window + rate-limit usage; self-hides when the session
              has no usage to show. Opening the card on a Claude / Codex /
              Copilot session refreshes the rate-limit windows from the
              machine's daemon (`fetch-provider-usage`). */}
          <ChatUsageIndicator ref={usageRef} usage={usage} fetchLimits={usageFetchLimits} />

          {/* Standalone toolbar buttons contributed by plugins (Tier 1). */}
          <PluginComposerActions ctx={composerCtx} disabled={disabled || !canSendMessage} />

        </div>

        {/* Send button — doubles as Stop while a turn is running.

            The swap is gated on an empty composer so mid-turn queueing still
            works: the moment the user types, the arrow comes back and the
            message goes into the queued-messages bar as before. That also
            means a stale ACTIVE status can never lock the user out of
            sending — typing always restores Send. */}
        <Button
          onClick={showStopButton ? onInterrupt : handleSendMessage}
          title={showStopButton ? stopLabel : undefined}
          aria-label={showStopButton ? stopLabel : 'Send message'}
          disabled={
            showStopButton
              ? false
              : disabled ||
                !canSendMessage ||
                isSending ||
                hasUploadingAttachments ||
                !hasComposerContent
          }
          variant="default"
          size="icon"
          className="shrink-0 rounded-full w-7 h-7 p-0 border-0 focus:outline-none focus:ring-0 focus-visible:ring-0 focus-visible:border-transparent focus-visible:outline-none"
        >
          <StateIcon state={sendIcon}>
            {sendIcon === 'busy' ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : sendIcon === 'stop' ? (
              // `size-*`, not `w-*`/`h-*`: the Button base class carries
              // `[&_svg:not([class*='size-'])]:size-4`, a descendant selector
              // that outspecifies plain width/height utilities and pins any
              // bare svg to 16px. A class containing `size-` is the opt-out the
              // guard is there for.
              <Square className="size-3" fill="currentColor" strokeWidth={0} />
            ) : (
              <ArrowUp className="w-3.5 h-3.5" />
            )}
          </StateIcon>
        </Button>
      </div>
      </div>
    </div>
  );
}));
