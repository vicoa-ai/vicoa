'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import useSWR from 'swr';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronsDownUp,
  ChevronsUpDown,
  Code,
  Columns2,
  Copy,
  Download,
  Eye,
  FileText,
  FolderTree,
  FolderGit2,
  GitCompareArrows,
  Link as LinkIcon,
  Loader2,
  MoreHorizontal,
  Pilcrow,
  Save,
  WrapText,
} from 'lucide-react';
import { ChatView } from '@/components/chat-view/chat-view';
import { AgentMemoryPane } from '@/components/dashboard/agent-memory-pane';
import { TaskDetail } from '@/app/dashboard/tasks/[taskId]/task-detail';
import { DetailPanel } from '@/app/dashboard/automation/components/detail-panel';
import { SharedDetailPanel } from '@/app/dashboard/automation/components/shared-detail-panel';
import { BasePicker } from '@/components/files-git-panel/base-picker';
import { shortRef } from '@/components/files-git-panel/base-choices';
import { BranchTab } from '@/components/files-git-panel/branch-tab';
import type { DiffNav } from '@/components/files-git-panel/diff-editor';
import { SelectionActionsMenu } from '@/components/dashboard/selection-actions-menu';
import { imageMimeType, isCsvPath, isHtmlPath, isMarkdownPath, mediaMimeType } from '@/components/files-git-panel/file-icon';
import { FileFindBar } from '@/components/files-git-panel/file-find-bar';
import { FileViewer } from '@/components/files-git-panel/file-viewer';
import { ChangesIndex, useGoToChange, type ChangesGroup } from '@/components/files-git-panel/changes-index';
import { buildChangesTree, filesInTreeOrder } from '@/components/files-git-panel/changes-tree';
import { BranchInfo, GitTab, type ChangedFile } from '@/components/files-git-panel/git-tab';
import { innermostRepoPath, workspacePath } from '@/components/files-git-panel/git-repos';
import { OpenInMenu } from '@/components/files-git-panel/open-in-menu';
import {
  ChangesHistoryPane,
  FileBanners,
  FileBreadcrumb,
  GitMenuItem,
  TipButton,
  basename,
} from '@/components/files-git-panel/panel-parts';
import { RefreshButton } from '@/components/files-git-panel/refresh-button';
import { RepoPicker } from '@/components/files-git-panel/repo-picker';
import { ScopeMenu } from '@/components/files-git-panel/scope-menu';
import { PANEL_BG } from '@/components/files-git-panel/styles';
import { useBranchCompareSnapshot } from '@/components/files-git-panel/use-branch-compare';
import { useCmFind } from '@/components/files-git-panel/use-cm-find';
import { useFileDownload } from '@/components/files-git-panel/use-file-download';
import { useInFileFind, type FindOptions } from '@/components/files-git-panel/use-in-file-find';
import { useSelectionQuote } from '@/components/files-git-panel/use-selection-quote';
import { fileViewState, readDiffBaseRefPref } from '@/components/files-git-panel/workspace-files';
import { useTerminalSessions } from '@/components/terminal-pane/terminal-sessions';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Collapse } from '@/components/ui/collapse';
import { IconSwap, StateIcon } from '@/components/ui/icon-swap';
import { NO_DRAG } from '@/lib/app-region';
import type { ReferenceKind } from '@/lib/backend-api';
import { createAnnotation, saveAnnotationHandoff } from '@/lib/chat-annotations';
import { currentComposer, onComposersChange, type ComposerTarget } from '@/lib/composer-target';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { comboInline, matchesShortcut } from '@/lib/desktop-shortcuts';
import { newChatDraftKey } from '@/lib/new-session-draft';
import { useProjects } from '@/lib/use-projects';
import { AGENT_CATALOG_FALLBACK } from '@/lib/agent-catalog';
import { onLayoutAhead } from '@/lib/layout-motion';
import { changesTreeColumn } from '@/lib/workspace/file-tree-width';
import {
  activeTab,
  findGroup,
  hasChat,
  newId,
  pinTab,
  tabKey,
  updateTabRef,
  type FileBaseRef,
  type Tab,
  type TabRef,
} from '@/lib/workspace/layout';
import { askHistoryFor } from '@/lib/workspace/history-view';
import { WorkspaceLinksProvider, type WorkspaceLinks } from '@/lib/workspace/links-context';
import { workspaceOfRow } from '@/lib/workspace/workspace-key';
import { useFadeOnChange } from '@/lib/hooks/use-fade-on-change';
import { useAgentProfiles } from '@/lib/use-agent-profiles';
import { useLayoutHold } from '@/lib/hooks/use-layout-hold';
import { useMessageStoreEntry } from '@/lib/hooks/use-message-store-entry';
import { cn } from '@/lib/utils';
import { FileTree, FileTreePane, useFileTreePane, useTreeWidth } from './file-tree';
import type { TabBodyProps } from './tab-kinds';
import { useBodyCovered, useGroupId, useWorkspace, type WorkspaceApi } from './workspace-context';

/** The workspace, read through a ref: for callbacks handed to children that
 *  must stay the same function across layout changes (a new callback would
 *  re-render every message link in a chat). */
function useWorkspaceRef(): React.MutableRefObject<WorkspaceApi> {
  const ws = useWorkspace();
  const ref = useRef(ws);
  ref.current = ws;
  return ref;
}

/** Links inside a tab open beside it, in the side panel: tasks, automations
 *  and sessions, from any folder, and web pages. */
function useBesideLinks(): WorkspaceLinks {
  const wsRef = useWorkspaceRef();
  const groupId = useGroupId();
  const { canUseBrowser } = useWorkspace();
  return useMemo<WorkspaceLinks>(
    () => ({
      openReference: (kind: ReferenceKind, id: string) => {
        const refs: Record<ReferenceKind, TabRef> = {
          task: { kind: 'task', taskId: id },
          automation: { kind: 'automation', automationId: id },
          session: { kind: 'session', instanceId: id },
        };
        wsRef.current.openBeside(refs[kind], groupId);
      },
      openWebPage: canUseBrowser ? (url: string) => void wsRef.current.openWebPage(url, groupId) : null,
    }),
    [wsRef, groupId, canUseBrowser],
  );
}

/** Opening from a tool view (the Changes list, the Files tree): into its own
 *  group, unless that group holds a chat, then beside it. */
export function useOpenFromTool(): (ref: TabRef, opts?: { preview?: boolean }) => void {
  const wsRef = useWorkspaceRef();
  const groupId = useGroupId();
  return useCallback(
    (ref: TabRef, opts?: { preview?: boolean }) => {
      const ws = wsRef.current;
      const group = findGroup(ws.layout.root, groupId);
      if (group && hasChat(group)) ws.openBeside(ref, groupId, opts);
      else ws.openHere(ref, groupId, opts);
    },
    [wsRef, groupId],
  );
}

// ── Chat ────────────────────────────────────────────────────────────────────

function useChatOpeners() {
  const wsRef = useWorkspaceRef();
  const groupId = useGroupId();
  const onOpenFile = useCallback(
    (path: string, line?: number) => wsRef.current.openFileAt(path, line, groupId),
    [wsRef, groupId],
  );
  const onOpenFolder = useCallback(
    (path: string) => {
      if (path) wsRef.current.tree.focusDir(path);
      wsRef.current.openBeside({ kind: 'files' }, groupId);
    },
    [wsRef, groupId],
  );
  const onShowChanges = useCallback(
    () => wsRef.current.openBeside({ kind: 'changes' }, groupId),
    [wsRef, groupId],
  );
  const onNewChat = useCallback(() => wsRef.current.newChat(groupId), [wsRef, groupId]);
  const onShowMemory = useCallback(
    (agentProfileId: string) => wsRef.current.openBeside({ kind: 'memory', agentProfileId }, groupId),
    [wsRef, groupId],
  );
  const onShowAgentSessions = useCallback(
    (agentProfileId: string) => {
      askHistoryFor({ agent: { profileId: agentProfileId } });
      wsRef.current.openBeside({ kind: 'history' }, groupId);
    },
    [wsRef, groupId],
  );
  const onAskInNewChat = useCallback(
    (quote: string, agent: string | null) => {
      const draftId = newId('d');
      saveAnnotationHandoff([createAnnotation(quote)], newChatDraftKey(draftId));
      wsRef.current.openBeside({ kind: 'new-chat', draftId, side: true, ...(agent ? { agent } : {}) }, groupId);
    },
    [wsRef, groupId],
  );
  return {
    onOpenFile,
    onOpenFolder,
    onShowChanges,
    onNewChat,
    onAskInNewChat,
    onShowMemory,
    onShowAgentSessions,
  };
}

export function ChatTabBody({ tab, actionsContainer }: TabBodyProps) {
  const wsRef = useWorkspaceRef();
  const ws = useWorkspace();
  const links = useBesideLinks();
  const { onOpenFile, onOpenFolder, onShowChanges, onNewChat, onAskInNewChat, onShowMemory, onShowAgentSessions } =
    useChatOpeners();
  const instanceId = tab.ref.kind === 'chat' ? tab.ref.instanceId : '';
  const hasFolder = ws.identity.hasFolder;
  const onAgentWorkingChange = useCallback(
    (working: boolean) => wsRef.current.reportAgentWorking(instanceId, working),
    [wsRef, instanceId],
  );
  // A new chat being written, or a session in the side panel, when it is the
  // tab in use, takes the window's shortcuts and paste; otherwise the chat the
  // URL names does.
  const focusedGroup = findGroup(ws.layout.root, ws.layout.focusedGroupId);
  const inUse = (focusedGroup ? activeTab(focusedGroup) : null)?.ref.kind;
  const usedElsewhere = inUse === 'new-chat' || inUse === 'session';
  if (!instanceId) return null;
  return (
    <WorkspaceLinksProvider value={links}>
      <ChatView
        key={instanceId}
        instanceId={instanceId}
        actionsContainer={actionsContainer}
        onOpenFile={hasFolder ? onOpenFile : undefined}
        onOpenFolder={hasFolder ? onOpenFolder : undefined}
        onShowChanges={hasFolder ? onShowChanges : undefined}
        onAgentWorkingChange={onAgentWorkingChange}
        onNewChat={hasFolder && ws.chats ? onNewChat : undefined}
        onAskInNewChat={hasFolder && ws.chats ? onAskInNewChat : undefined}
        onShowMemory={onShowMemory}
        onShowAgentSessions={onShowAgentSessions}
        // The chat the URL names is the one in use (the last chat focused).
        focused={instanceId === ws.instanceId && !usedElsewhere}
      />
    </WorkspaceLinksProvider>
  );
}

export function SessionTabBody({ tab, actionsContainer }: TabBodyProps) {
  const ws = useWorkspace();
  const groupId = useGroupId();
  const links = useBesideLinks();
  const openers = useChatOpeners();
  const instanceId = tab.ref.kind === 'session' ? tab.ref.instanceId : '';
  const { recentInstances } = useAgentDashboard();
  const entry = useMessageStoreEntry(instanceId);
  const row = entry?.instance ?? recentInstances.find((r) => r.id === instanceId) ?? null;
  const worksInThisFolder = ws.identity.hasFolder && row !== null && workspaceOfRow(row).key === ws.identity.key;
  const group = findGroup(ws.layout.root, groupId);
  const inUse = ws.layout.focusedGroupId === groupId && group?.activeTabId === tab.id;
  if (!instanceId) return null;
  return (
    <WorkspaceLinksProvider value={links}>
      <ChatView
        key={instanceId}
        instanceId={instanceId}
        actionsContainer={actionsContainer}
        onOpenFile={worksInThisFolder ? openers.onOpenFile : undefined}
        onOpenFolder={worksInThisFolder ? openers.onOpenFolder : undefined}
        onShowChanges={worksInThisFolder ? openers.onShowChanges : undefined}
        onNewChat={worksInThisFolder && ws.chats ? openers.onNewChat : undefined}
        onAskInNewChat={worksInThisFolder && ws.chats ? openers.onAskInNewChat : undefined}
        onShowMemory={openers.onShowMemory}
        onShowAgentSessions={openers.onShowAgentSessions}
        onSent={tab.preview ? () => ws.update((l) => pinTab(l, tab.id)) : undefined}
        focused={inUse}
      />
    </WorkspaceLinksProvider>
  );
}

// ── An agent's memory ───────────────────────────────────────────────────────

export function MemoryTabBody({ tab }: TabBodyProps) {
  const openFromTool = useOpenFromTool();
  const { byId, loaded } = useAgentProfiles();
  const profile = tab.ref.kind === 'memory' ? byId.get(tab.ref.agentProfileId) : undefined;
  if (!profile) {
    return loaded ? (
      <div className="flex h-full items-center justify-center px-4 text-center font-mono text-sm text-muted-foreground">
        This agent is no longer here.
      </div>
    ) : null;
  }
  return (
    <AgentMemoryPane
      key={profile.id}
      profile={profile}
      onAsked={(sessionId) => openFromTool({ kind: 'session', instanceId: sessionId })}
    />
  );
}

// ── Shared bits ─────────────────────────────────────────────────────────────

function NoFolder() {
  return (
    <div className="flex h-full items-center justify-center px-4 text-center font-mono text-sm text-muted-foreground">
      Connect a machine to browse files and see git changes.
    </div>
  );
}

/** The row under the strip that holds a tool's own controls. */
export function ToolRow({ children }: { children: React.ReactNode }) {
  return (
    <div style={NO_DRAG} className="flex flex-shrink-0 items-center gap-1 border-b border-border px-2 py-1">
      {children}
    </div>
  );
}

// ── Changes ─────────────────────────────────────────────────────────────────

const SPLIT_FROM_PX = 480;
/** Beside the tree, this many files or fewer start with their diffs open: a
 *  second list of names would say nothing the tree doesn't. */
const UNFOLD_UP_TO = 20;
const autoUnfoldedLists = new Set<string>();

function inTreeOrder<File extends ChangedFile>(files: File[]): File[] {
  return filesInTreeOrder(buildChangesTree(files));
}

export function ChangesTabBody() {
  const ws = useWorkspace();
  const openFromTool = useOpenFromTool();
  const { git, commits, gitRepo } = ws;
  const { repos, repo, compare: compareStore } = gitRepo;
  const compare = useBranchCompareSnapshot(compareStore);
  const gridRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const comparedRef = useRef<HTMLDivElement>(null);
  useLayoutHold(listRef, 'start');
  useFadeOnChange(comparedRef, [gitRepo.view, gitRepo.cwd, gitRepo.base].join('\n'));
  const treeWidth = useTreeWidth();
  const [room, setRoom] = useState<{ split: boolean; column: number | null }>({ split: false, column: null });
  useLayoutEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const measure = () => {
      const { width } = el.getBoundingClientRect();
      const split = width >= SPLIT_FROM_PX;
      const column = changesTreeColumn(width, treeWidth);
      setRoom((prev) => (prev.split === split && prev.column === column ? prev : { split, column }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    const offAhead = onLayoutAhead(measure);
    return () => {
      observer.disconnect();
      offAhead();
    };
  }, [treeWidth]);

  const inBranchView = gitRepo.view === 'branch';
  const anyOpen = (inBranchView ? compare : git).expanded.size > 0;
  const toggleFile = (path: string, staged: boolean) =>
    inBranchView ? compareStore?.toggle(path) : git.toggleExpand(path, staged);
  const expandAll = inBranchView ? compareStore?.expandAll : git.expandAll;
  const collapseAll = inBranchView ? compareStore?.collapseAll : git.collapseAll;

  const treeBeside = git.treeView && room.column !== null;
  const status = useMemo(() => {
    if (!git.status || !treeBeside) return git.status;
    const { staged, unstaged, untracked } = git.status;
    return {
      ...git.status,
      staged: inTreeOrder(staged),
      unstaged: inTreeOrder(unstaged),
      untracked: inTreeOrder(untracked),
    };
  }, [git.status, treeBeside]);
  const compared = useMemo(
    () => (compare.result && treeBeside ? { ...compare.result, files: inTreeOrder(compare.result.files) } : compare.result),
    [compare.result, treeBeside],
  );
  const groups: ChangesGroup[] = inBranchView
    ? [{ label: null, staged: false, files: compared?.files ?? [] }]
    : [
        { label: 'Staged', staged: true, files: status?.staged ?? [] },
        { label: 'Unstaged', staged: false, files: status?.unstaged ?? [] },
        { label: 'Untracked', staged: false, files: status?.untracked ?? [] },
      ];
  const fileCount = groups.reduce((n, group) => n + group.files.length, 0);
  const showTree = treeBeside && fileCount > 0;
  const { picked, goTo } = useGoToChange({
    listRef,
    diffs: inBranchView ? compare.diffs : git.diffs,
    expanded: inBranchView ? compare.expanded : git.expanded,
    toggle: toggleFile,
  });

  const listKey = [ws.identity.machineId, gitRepo.cwd, gitRepo.view, gitRepo.base].join('\n');
  useEffect(() => {
    if (!showTree || fileCount > UNFOLD_UP_TO || autoUnfoldedLists.has(listKey)) return;
    autoUnfoldedLists.add(listKey);
    if (!anyOpen) expandAll?.();
  }, [showTree, fileCount, listKey, anyOpen, expandAll]);

  if (!ws.identity.hasFolder) return <NoFolder />;

  const hasChangedSubmodule =
    (git.status?.staged.some((e) => e.is_submodule) ?? false) ||
    (git.status?.unstaged.some((e) => e.is_submodule) ?? false);
  const handleCommit = () => {
    void git.commit(git.commitMessage).then((ok) => {
      if (ok) commits.refresh();
    });
  };
  // A folder that is no repository may still hold some: no verdict before the
  // list of them is in.
  const statusError = repos === null && git.statusError === 'not_a_repo' ? null : git.statusError;
  const unreadable = statusError !== null && !git.status;
  const openDiff = (path: string, newTab: boolean | undefined, baseRef?: FileBaseRef) =>
    openFromTool(
      {
        kind: 'file',
        path: workspacePath(repo, path),
        mode: 'diff',
        ...(repo ? { repo } : {}),
        ...(baseRef ? { baseRef } : {}),
      },
      { preview: !newTab },
    );
  const openBranchDiff = (path: string, newTab: boolean | undefined) => {
    const { result } = compare;
    if (!result) return;
    const renamedFrom = result.files.find((file) => file.path === path)?.old_path;
    openDiff(path, newTab, {
      commit: result.merge_base,
      branch: result.base_name,
      ...(renamedFrom ? { path: renamedFrom } : {}),
    });
  };

  const hasRepoPicker = repos?.some((r) => r.path !== '') ?? false;
  return (
    <TooltipProvider delayDuration={300}>
      <div
        ref={gridRef}
        data-file-grid
        className="relative grid h-full min-h-0"
        style={{
          backgroundColor: PANEL_BG,
          gridTemplateRows: 'auto minmax(0, 1fr)',
          gridTemplateColumns: 'minmax(0, 1fr) auto',
          ...(room.column === null ? {} : { '--tree-width': `${room.column}px` }),
        }}
      >
        <div className="col-span-full row-start-1 min-w-0">
          <ToolRow>
            <div className="@container/scope flex min-w-0 flex-1 items-center gap-1">
              {/* Hidden, not removed: when the repositories arrive, the folder's own
                  `not_a_repo` lingers for a moment, and removing the menu then would
                  close it. */}
              <div className={unreadable ? 'hidden' : 'contents'}>
                <ScopeMenu view={gitRepo.view} onChange={gitRepo.setView} />
              </div>
              {repos && hasRepoPicker && (
                <RepoPicker
                  machineId={ws.identity.machineId}
                  workspaceCwd={ws.identity.cwd}
                  repos={repos}
                  selected={repo}
                  onChange={gitRepo.setRepo}
                  refreshRepos={gitRepo.refreshRepos}
                />
              )}
              {inBranchView && !unreadable ? (
                <>
                  <BranchInfo
                    status={git.status}
                    nameOnly
                    className={cn(
                      'ml-1 hidden',
                      hasRepoPicker ? '@min-[27rem]/scope:flex' : '@min-[18rem]/scope:flex',
                    )}
                  />
                  {compare.error !== 'no_handler' && (
                    <BasePicker
                      machineId={ws.identity.machineId}
                      cwd={gitRepo.cwd}
                      base={gitRepo.base}
                      baseName={
                        compare.result?.base_name ??
                        (gitRepo.base ? shortRef(gitRepo.base) : compare.loading ? '…' : null)
                      }
                      currentBranch={git.status && !git.status.detached_head ? git.status.branch : null}
                      onChange={gitRepo.setBase}
                    />
                  )}
                </>
              ) : (
                <BranchInfo status={git.status} className="ml-1" />
              )}
            </div>
            <RefreshButton
              onClick={() => {
                gitRepo.refreshRepos();
                ws.refreshGit();
              }}
            />
            <TipButton label={anyOpen ? 'Collapse all' : 'Expand all'} onClick={() => (anyOpen ? collapseAll : expandAll)?.()}>
              <IconSwap
                active={anyOpen}
                from={<ChevronsUpDown className="h-4 w-4" />}
                to={<ChevronsDownUp className="h-4 w-4" />}
              />
            </TipButton>
            {room.split && (
              <TipButton
                label={git.splitView ? 'Unified view' : 'Split view'}
                active={git.splitView}
                onClick={git.toggleSplitView}
              >
                <Columns2 className="h-4 w-4" />
              </TipButton>
            )}
            <TipButton
              label={git.treeView ? 'View as list' : 'View as tree'}
              active={git.treeView}
              onClick={git.toggleTreeView}
            >
              <FolderTree className="h-4 w-4" />
            </TipButton>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="More actions"
                  className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-[13rem] p-0 py-1">
                <GitMenuItem icon={<WrapText className="h-3.5 w-3.5" />} label="Word wrap" active={git.wrapLines} onClick={git.toggleWrap} />
                <GitMenuItem
                  icon={<Pilcrow className="h-3.5 w-3.5" />}
                  label="Hide whitespace"
                  active={git.hideWhitespace}
                  onClick={git.toggleHideWhitespace}
                />
                {hasChangedSubmodule && !inBranchView && (
                  <GitMenuItem
                    icon={<FolderGit2 className="h-3.5 w-3.5" />}
                    label="Changes inside submodules"
                    active={git.expandSubmodules}
                    onClick={git.toggleExpandSubmodules}
                  />
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </ToolRow>
        </div>
        <div className="relative col-start-1 row-start-2 min-h-0 min-w-0">
          <div ref={listRef} className="flex h-full flex-col">
            <div ref={comparedRef} className="min-h-0 flex-1 overflow-hidden">
              {inBranchView && !unreadable ? (
                <BranchTab
                  compare={{ ...compare, result: compared }}
                  store={compareStore}
                  base={gitRepo.base}
                  uncommittedCount={ws.changedStatus.size}
                  wrapLines={git.wrapLines}
                  splitView={git.splitView}
                  splitDiffEnabled={room.split}
                  treeView={git.treeView && !treeBeside}
                  onUseDefaultBase={() => gitRepo.setBase(null)}
                  onOpenFile={(path, opts) => openBranchDiff(path, opts?.newTab)}
                />
              ) : (
                <GitTab
                  status={status}
                  statusLoading={git.statusLoading}
                  statusError={statusError}
                  diffs={git.diffs}
                  expanded={git.expanded}
                  wrapLines={git.wrapLines}
                  splitView={git.splitView}
                  splitDiffEnabled={room.split}
                  treeView={git.treeView && !treeBeside}
                  submoduleView={{
                    enabled: git.expandSubmodules,
                    submodules: git.submodules,
                    submoduleDiffs: git.submoduleDiffs,
                    expandedSubFiles: git.expandedSubFiles,
                    onToggleSubFile: git.toggleSubFile,
                  }}
                  pendingPaths={git.pendingPaths}
                  writeError={git.writeError}
                  committing={git.committing}
                  commitMessage={git.commitMessage}
                  onCommitMessageChange={git.setCommitMessage}
                  onCommit={handleCommit}
                  onDismissWriteError={git.clearWriteError}
                  onToggleExpand={git.toggleExpand}
                  onStage={git.stagePath}
                  onUnstage={git.unstagePath}
                  onOpenFile={(path, opts) => openDiff(path, opts?.newTab)}
                  onShowBranch={() => gitRepo.setView('branch')}
                />
              )}
            </div>
            <ChangesHistoryPane
              commits={commits}
              wrapLines={git.wrapLines}
              splitView={git.splitView && room.split}
              containerRef={listRef}
            />
          </div>
        </div>
        {/* Left out until there are changes, so that it slides for a click on
            its button and not for the first status that comes in. */}
        {fileCount > 0 && room.column !== null && (
          <FileTreePane pane={{ shown: git.treeView, column: room.column, dismiss: () => {} }}>
            <ChangesIndex groups={groups} picked={picked} onPick={goTo} />
          </FileTreePane>
        )}
      </div>
    </TooltipProvider>
  );
}

// ── Files ───────────────────────────────────────────────────────────────────

export function FilesTabBody() {
  const { identity } = useWorkspace();
  const openFromTool = useOpenFromTool();
  if (!identity.hasFolder) return <NoFolder />;
  return (
    <TooltipProvider delayDuration={300}>
      <FileTree onOpen={openFromTool} />
    </TooltipProvider>
  );
}

// ── A file ──────────────────────────────────────────────────────────────────

/** Where each file tab was scrolled to, so showing it again lands there.
 *  Kept for the app run, by tab. */
const scrollAnchors = new Map<string, { line: number; offset: number }>();

function readFlag(key: string, fallback = false): boolean {
  try {
    const saved = window.localStorage.getItem(key);
    return saved === null ? fallback : saved === '1';
  } catch {
    return fallback; // Storage blocked.
  }
}

function writeFlag(key: string, on: boolean): void {
  try {
    window.localStorage.setItem(key, on ? '1' : '0');
  } catch {
    // Storage blocked: the choice just isn't remembered.
  }
}

const WRAP_FLAG = 'vicoa:files:word-wrap';

/** A file, and the tree beside it. The group's file tabs share this body, so
 *  the tree keeps its place, its search and its scroll from one to the next. */
export function FileTabBody({ tab }: TabBodyProps) {
  const { identity, files, tree } = useWorkspace();
  const openFromTool = useOpenFromTool();
  const gridRef = useRef<HTMLDivElement>(null);
  const pane = useFileTreePane(gridRef);
  const [wrap, setWrap] = useState(true);
  useEffect(() => setWrap(readFlag(WRAP_FLAG, true)), []);
  if (tab.ref.kind !== 'file') return null;
  return (
    <TooltipProvider delayDuration={300}>
      <div
        ref={gridRef}
        data-file-grid
        className="relative grid h-full min-h-0"
        style={{
          backgroundColor: PANEL_BG,
          gridTemplateRows: 'auto minmax(0, 1fr)',
          gridTemplateColumns: 'minmax(0, 1fr) auto',
          ...(pane.column === null ? {} : { '--tree-width': `${pane.column}px` }),
        }}
      >
        {!identity.hasFolder || !files ? (
          <div className="row-span-full">
            <NoFolder />
          </div>
        ) : (
          <>
            <FileView
              key={tab.id}
              tab={tab}
              wrap={wrap}
              onToggleWrap={() => {
                writeFlag(WRAP_FLAG, !wrap);
                setWrap(!wrap);
              }}
              treeShown={pane.shown}
              onToggleTree={pane.toggle}
              onRevealDir={(dir) => {
                pane.show();
                tree.focusDir(dir);
              }}
            />
            <FileTreePane pane={pane}>
              <FileTree
                activePath={tab.ref.path}
                onOpen={(ref, opts) => {
                  pane.dismiss();
                  openFromTool(ref, opts);
                }}
              />
            </FileTreePane>
          </>
        )}
      </div>
    </TooltipProvider>
  );
}

function FileView({
  tab,
  wrap,
  onToggleWrap,
  treeShown,
  onToggleTree,
  onRevealDir,
}: {
  tab: Tab;
  wrap: boolean;
  onToggleWrap: () => void;
  treeShown: boolean;
  onToggleTree: () => void;
  onRevealDir: (dirPath: string) => void;
}) {
  const ws = useWorkspace();
  const wsRef = useWorkspaceRef();
  const { files, filesSnapshot, identity } = ws;
  const ref = tab.ref.kind === 'file' ? tab.ref : null;
  const path = ref?.path ?? '';
  const mode = ref?.mode ?? 'edit';
  const baseRef = ref ? (ref.baseRef ?? readDiffBaseRefPref()) : 'HEAD';
  const branchBase = typeof baseRef === 'object' ? baseRef : null;
  const repo = ref?.repo;

  useEffect(() => {
    if (files && path && mode === 'diff') files.ensureBase(path, baseRef, repo);
  }, [files, path, mode, baseRef, repo]);

  const anchor = scrollAnchors.get(tab.id);
  const state = fileViewState(
    {
      path,
      viewMode: mode,
      baseRef: mode === 'diff' ? baseRef : null,
      repo,
      preview: !!tab.preview,
      scrollLine: anchor?.line,
      scrollOffset: anchor?.offset,
    },
    filesSnapshot.buffers,
    filesSnapshot.bases,
  );

  const [sourceView, setSourceView] = useState(false);
  const [diffNav, setDiffNav] = useState<DiffNav | null>(null);
  const [diffSideBySide, setDiffSideBySide] = useState(false);
  useEffect(() => setDiffSideBySide(readFlag('vicoa:files:diff-side-by-side')), []);
  const [copied, setCopied] = useState<'contents' | 'path' | null>(null);
  const download = useFileDownload({ machineId: identity.machineId, cwd: identity.cwd });

  // ⌘F finds in this file while focus is inside it (else the chat's own find
  // takes it).
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findCase, setFindCase] = useState(false);
  const [findWord, setFindWord] = useState(false);
  const [findRegex, setFindRegex] = useState(false);
  const [findCmSurface, setFindCmSurface] = useState(false);
  const findOptions = useMemo<FindOptions>(
    () => ({ caseSensitive: findCase, regexp: findRegex, wholeWord: findWord }),
    [findCase, findRegex, findWord],
  );
  const cmFind = useCmFind(bodyRef, findQuery, findOptions, findOpen && findCmSurface);
  const domFind = useInFileFind(bodyRef, findQuery, findOpen && !findCmSurface, findOptions, `${tab.id}:${mode}`);
  const find = findCmSurface ? cmFind : domFind;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || !matchesShortcut(event, 'find-in-page')) return;
      const inside = event.target instanceof Node && (rootRef.current?.contains(event.target) ?? false);
      if (!inside) return;
      // Ahead of CodeMirror's own search panel.
      event.preventDefault();
      event.stopPropagation();
      if (findOpen) {
        const input = rootRef.current?.querySelector<HTMLInputElement>('input[data-file-find]');
        input?.focus();
        input?.select();
        return;
      }
      setFindCmSurface(!!bodyRef.current?.querySelector('.cm-editor'));
      const selection = window.getSelection?.()?.toString().trim() ?? '';
      if (selection) setFindQuery(selection.slice(0, 200));
      setFindOpen(true);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [findOpen]);
  useEffect(() => setFindOpen(false), [mode]);

  const reveal = ws.reveal && ws.reveal.tabKey === tabKey(tab.ref) ? ws.reveal : null;
  // A link to a line opens the source: the rendered page and the table don't
  // scroll to one.
  const revealsSourceLine = !!reveal && (isHtmlPath(basename(path)) || isCsvPath(basename(path)));
  useEffect(() => {
    if (revealsSourceLine) setSourceView(true);
  }, [revealsSourceLine, reveal?.nonce]);

  const composer = useSyncExternalStore(onComposersChange, currentComposer, () => null);
  // The composer that took the quote takes its comment, whatever is in use by then.
  const quotedIn = useRef<ComposerTarget | null>(null);
  const readQuote = useSelectionQuote(path);
  const viewerRef = useRef<HTMLDivElement>(null);
  useLayoutHold(bodyRef, 'start');
  const waiting = state.loading || (mode === 'diff' && !state.error && (!state.base || state.base.loading));
  useFadeOnChange(viewerRef, waiting ? null : [path, mode, sourceView, mode === 'diff' && diffSideBySide].join('\n'));
  const getViewer = useCallback(() => viewerRef.current, []);

  if (!ref || !files) return null;

  const name = basename(path);
  const isMarkdown = isMarkdownPath(name);
  const isHtml = isHtmlPath(name);
  const isCsv = isCsvPath(name);
  const hasRendered = isMarkdown || isHtml || isCsv;
  const unsaved = state.editing && (state.dirty || state.saving);
  const changed = ws.changedStatus.has(path);
  const staged = ws.stagedPaths.has(path);
  const inDiff = mode === 'diff';
  const rendered = hasRendered && !inDiff && !sourceView;
  const showsLines =
    !rendered &&
    !!state.result &&
    !state.result.is_binary &&
    imageMimeType(name) === null &&
    mediaMimeType(name) === null;

  const setMode = (next: 'edit' | 'diff') => {
    const holder = ref.repo ?? innermostRepoPath(wsRef.current.gitRepo.repos, path);
    wsRef.current.update((l) => updateTabRef(l, tab.id, { ...ref, mode: next, ...(holder ? { repo: holder } : {}) }));
  };
  const copy = async (what: 'contents' | 'path') => {
    const text = what === 'contents' ? state.result?.content : path;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      // Clipboard refused (no permission, page not focused): nothing to undo.
    }
  };

  return (
    // No box of its own: its toolbar and body are rows of the grid it shares
    // with the tree.
    <div ref={rootRef} className="contents">
      <div className="col-span-full row-start-1 min-w-0">
        <ToolRow>
          <FileBreadcrumb path={path} onOpenDir={onRevealDir} />
          <div className="flex flex-shrink-0 items-center gap-0.5">
            <Collapse axis="x" open={unsaved}>
              <TipButton
                label={
                  state.saving
                    ? 'Saving'
                    : `Save (${comboInline({ code: 'KeyS', meta: true, shift: false, alt: false })})`
                }
                onClick={() => {
                  if (!state.saving) void files.save(path);
                }}
              >
                <StateIcon state={state.saving ? 'saving' : 'save'}>
                  {state.saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                </StateIcon>
              </TipButton>
            </Collapse>
            {inDiff && branchBase && (
              <span
                title={`Everything this branch changes in the file since it left ${branchBase.branch}`}
                className="mr-1 max-w-[10rem] truncate font-mono text-[11px] text-muted-foreground"
              >
                vs {branchBase.branch}
              </span>
            )}
            {(changed || inDiff || branchBase) && (
              <TipButton label={inDiff ? 'Edit file' : 'View changes'} active={inDiff} onClick={() => setMode(inDiff ? 'edit' : 'diff')}>
                <IconSwap
                  active={inDiff}
                  from={<GitCompareArrows className="h-4 w-4" />}
                  to={<FileText className="h-4 w-4" />}
                />
              </TipButton>
            )}
            <Collapse axis="x" open={inDiff}>
              <div className="flex items-center gap-0.5">
                <TipButton label="Previous change" disabled={!diffNav || diffNav.count === 0} onClick={() => diffNav?.prev()}>
                  <ArrowUp className="h-4 w-4" />
                </TipButton>
                <TipButton label="Next change" disabled={!diffNav || diffNav.count === 0} onClick={() => diffNav?.next()}>
                  <ArrowDown className="h-4 w-4" />
                </TipButton>
                <TipButton
                  label={diffSideBySide ? 'Unified view' : 'Split view'}
                  active={diffSideBySide}
                  onClick={() => {
                    setDiffSideBySide((v) => {
                      writeFlag('vicoa:files:diff-side-by-side', !v);
                      return !v;
                    });
                  }}
                >
                  <Columns2 className="h-4 w-4" />
                </TipButton>
              </div>
            </Collapse>
            {hasRendered && !inDiff && (
              <TipButton
                label={sourceView ? (isHtml ? 'Preview' : isCsv ? 'Table view' : 'Formatted view') : 'Source view'}
                active={sourceView}
                onClick={() => setSourceView((v) => !v)}
              >
                <IconSwap active={sourceView} from={<Code className="h-4 w-4" />} to={<Eye className="h-4 w-4" />} />
              </TipButton>
            )}
            <OpenInMenu machineId={identity.machineId} cwd={identity.cwd} path={path} />
            <TipButton label={treeShown ? 'Hide file tree' : 'Show file tree'} active={treeShown} onClick={onToggleTree}>
              <FolderTree className="h-4 w-4" />
            </TipButton>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="More actions"
                  className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-[13rem] p-0 py-1">
                {inDiff && staged && !branchBase && (
                  <GitMenuItem
                    icon={<GitCompareArrows className="h-3.5 w-3.5" />}
                    label="Compare against staged"
                    active={baseRef === 'index'}
                    onClick={() =>
                      wsRef.current.update((l) =>
                        updateTabRef(l, tab.id, { ...ref, baseRef: baseRef === 'index' ? 'HEAD' : 'index' }),
                      )
                    }
                  />
                )}
                {showsLines && (
                  <GitMenuItem
                    icon={<WrapText className="h-3.5 w-3.5" />}
                    label="Word wrap"
                    active={wrap}
                    onClick={onToggleWrap}
                  />
                )}
                {((inDiff && staged && !branchBase) || showsLines) && <DropdownMenuSeparator />}
                <GitMenuItem
                  icon={<IconSwap active={copied === 'contents'} from={<Copy className="h-3.5 w-3.5" />} to={<Check className="h-3.5 w-3.5" />} />}
                  label={copied === 'contents' ? 'Copied' : 'Copy file contents'}
                  onClick={() => void copy('contents')}
                />
                <GitMenuItem
                  icon={<IconSwap active={copied === 'path'} from={<LinkIcon className="h-3.5 w-3.5" />} to={<Check className="h-3.5 w-3.5" />} />}
                  label={copied === 'path' ? 'Copied' : 'Copy file path'}
                  onClick={() => void copy('path')}
                />
                <GitMenuItem
                  icon={<Download className="h-3.5 w-3.5" />}
                  label="Download file"
                  onClick={() => void download.start(path)}
                />
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </ToolRow>
      </div>
      <div className="relative col-start-1 row-start-2 min-h-0 min-w-0">
        <div ref={bodyRef} className="relative flex h-full flex-col">
          {findOpen && (
            <FileFindBar
              query={findQuery}
              onQueryChange={setFindQuery}
              matchCount={find.matchCount}
              activeOrdinal={find.activeOrdinal}
              regexError={find.regexError}
              onNext={find.goNext}
              onPrev={find.goPrev}
              onClose={() => setFindOpen(false)}
              caseSensitive={findCase}
              onToggleCase={() => setFindCase((v) => !v)}
              wholeWord={findWord}
              onToggleWholeWord={() => setFindWord((v) => !v)}
              regexp={findRegex}
              onToggleRegexp={() => setFindRegex((v) => !v)}
            />
          )}
          <FileBanners
            file={state}
            onReload={() => void files.takeDiskContent(path)}
            onOverwrite={() => void files.save(path, { force: true })}
            download={download.status}
            onCancelDownload={download.cancel}
            onDismissDownload={download.dismiss}
          />
          <div ref={viewerRef} className="relative min-h-0 flex-1">
            <FileViewer
              key={`${tab.id}:${mode}`}
              state={state}
              wrap={rendered || wrap}
              machineId={identity.machineId}
              cwd={identity.cwd}
              onDownload={() => void download.start(path)}
              source={sourceView}
              diffSideBySide={diffSideBySide}
              revealLine={reveal ? { line: reveal.line, nonce: reveal.nonce } : undefined}
              onRevealed={ws.clearReveal}
              onDraftChange={(content) => {
                // Editing a preview tab keeps it: the next single click must
                // not reuse its slot and drop the edit.
                if (files.updateDraft(path, content) && tab.preview) wsRef.current.update((l) => pinTab(l, tab.id));
              }}
              onSave={() => void files.save(path)}
              onScrollAnchor={(_path, line, offset) => {
                if (line > 1) scrollAnchors.set(tab.id, { line, offset });
                else scrollAnchors.delete(tab.id);
              }}
              onDiffNav={setDiffNav}
            />
            {composer && (
              <SelectionActionsMenu
                getContainer={getViewer}
                readQuote={readQuote}
                canSend={composer.sendsComments}
                onAddToChat={(quote) => {
                  quotedIn.current = composer;
                  return composer.addAnnotation(quote);
                }}
                onCommentAnnotation={(id, comment, send) => quotedIn.current?.commentAnnotation(id, comment, send)}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── A terminal ──────────────────────────────────────────────────────────────

export function TerminalTabBody({ tab }: TabBodyProps) {
  const { terminalKey, layout } = useWorkspace();
  const covered = useBodyCovered();
  const { attachTerminalViewport, remeasure, sessions, restoring } = useTerminalSessions();
  const terminalId = tab.ref.kind === 'terminal' ? tab.ref.terminalId : '';
  const alive = (sessions[terminalKey]?.terminals ?? []).some((t) => t.id === terminalId);
  // The keep-alive pane lays itself over this box while it is registered; each
  // terminal tab on screen has its own.
  const viewportRef = useCallback(
    (el: HTMLDivElement | null) => {
      if (terminalId) attachTerminalViewport(terminalKey, terminalId, el);
    },
    [attachTerminalViewport, terminalKey, terminalId],
  );
  // A layout change can move this box without resizing it.
  useEffect(() => {
    remeasure();
  }, [layout, remeasure]);
  if (!alive) {
    return (
      <div className="flex h-full items-center justify-center font-mono text-sm text-muted-foreground">
        {restoring.has(terminalKey) ? 'Reconnecting…' : 'This terminal has closed.'}
      </div>
    );
  }
  // Covered, the shell goes off screen (it keeps running) until uncovered.
  return <div ref={covered ? undefined : viewportRef} className="absolute inset-0" />;
}

// ── A task ──────────────────────────────────────────────────────────────────

/** From this width a task tab is laid out as the task's own page, with the
 * property rail beside the description; narrower, as one column. */
const TASK_PAGE_MIN_WIDTH = 760;

export function TaskTabBody({ tab }: TabBodyProps) {
  const router = useRouter();
  const links = useBesideLinks();
  const wsRef = useWorkspaceRef();
  const groupId = useGroupId();
  // A session started from the task gets a new chat with the task picked.
  const startSession = useCallback(
    (taskId: string, subtaskIds: string[]) => wsRef.current.startTaskSession(taskId, subtaskIds, groupId),
    [wsRef, groupId],
  );
  // Back to the list in this same tab, so browsing tasks from it doesn't
  // leave a tab behind for each one.
  const backToTasks = useCallback(
    () => wsRef.current.update((l) => updateTabRef(l, tab.id, { kind: 'tasks' })),
    [wsRef, tab.id],
  );
  const containerRef = useRef<HTMLDivElement>(null);
  // Measured before paint, so a wide tab never shows the column first.
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => setWide(el.getBoundingClientRect().width >= TASK_PAGE_MIN_WIDTH);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    const offAhead = onLayoutAhead(measure);
    return () => {
      observer.disconnect();
      offAhead();
    };
  }, []);
  if (tab.ref.kind !== 'task') return null;
  return (
    <WorkspaceLinksProvider value={links}>
      <div ref={containerRef} className="custom-scrollbar h-full overflow-y-auto">
        <TaskDetail
          taskId={tab.ref.taskId}
          variant={wide ? 'page' : 'panel'}
          className="px-5 py-4"
          onBack={wsRef.current.isOwner ? backToTasks : undefined}
          onOpenSession={(id) => router.push(`/dashboard/sessions/${id}`)}
          onStartSession={wsRef.current.isOwner ? startSession : undefined}
        />
      </div>
    </WorkspaceLinksProvider>
  );
}

// ── An automation ───────────────────────────────────────────────────────────

export function AutomationTabBody({ tab }: TabBodyProps) {
  const { api } = useAgentDashboard();
  const ws = useWorkspace();
  const links = useBesideLinks();
  const automationId = tab.ref.kind === 'automation' ? tab.ref.automationId : '';
  const { data: automation, error, mutate } = useSWR(
    api && automationId ? ['workspace-automation', automationId] : null,
    () => api?.getAutomation(automationId) ?? null,
    { revalidateOnFocus: false },
  );
  const { data: machines } = useSWR(api ? ['workspace-automation-machines'] : null, () => api?.listMachines() ?? [], {
    revalidateOnFocus: false,
  });
  const projects = useProjects().projects ?? [];

  if (!api || !automationId) return null;
  if (error) {
    return (
      <div className="flex h-full items-center justify-center font-mono text-sm text-muted-foreground">
        Couldn&apos;t load this automation
      </div>
    );
  }
  if (!automation) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      </div>
    );
  }
  const close = () => ws.closeTab(tab.id);
  return (
    <WorkspaceLinksProvider value={links}>
      <div className="h-full min-h-0">
        {automation.owner != null ? (
          <SharedDetailPanel
            api={api}
            automation={automation}
            project={projects.find((p) => p.id === automation.project_id) ?? null}
            catalog={AGENT_CATALOG_FALLBACK}
            onClose={close}
          />
        ) : (
          <DetailPanel
            api={api}
            automation={automation}
            machines={machines ?? []}
            projects={projects}
            onSaved={(saved) => void mutate(saved, { revalidate: false })}
            onClose={close}
          />
        )}
      </div>
    </WorkspaceLinksProvider>
  );
}
