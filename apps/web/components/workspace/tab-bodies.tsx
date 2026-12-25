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
  ListTree,
  Loader2,
  MoreHorizontal,
  Pilcrow,
  RefreshCw,
  Save,
  WrapText,
} from 'lucide-react';
import { ChatView } from '@/components/chat-view/chat-view';
import { TaskDetail } from '@/app/dashboard/tasks/[taskId]/task-detail';
import { DetailPanel } from '@/app/dashboard/automation/components/detail-panel';
import { SharedDetailPanel } from '@/app/dashboard/automation/components/shared-detail-panel';
import type { DiffNav } from '@/components/files-git-panel/diff-editor';
import { SelectionActionsMenu } from '@/components/dashboard/selection-actions-menu';
import { imageMimeType, isCsvPath, isHtmlPath, isMarkdownPath, mediaMimeType } from '@/components/files-git-panel/file-icon';
import { FileFindBar } from '@/components/files-git-panel/file-find-bar';
import { FileViewer } from '@/components/files-git-panel/file-viewer';
import { BranchInfo, GitTab } from '@/components/files-git-panel/git-tab';
import { OpenInMenu } from '@/components/files-git-panel/open-in-menu';
import {
  ChangesHistoryPane,
  FileBanners,
  FileBreadcrumb,
  GitMenuItem,
  TipButton,
  basename,
} from '@/components/files-git-panel/panel-parts';
import { PANEL_BG } from '@/components/files-git-panel/styles';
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
import { NO_DRAG } from '@/lib/app-region';
import type { ReferenceKind } from '@/lib/backend-api';
import { currentComposer, onComposersChange, type ComposerTarget } from '@/lib/composer-target';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { comboInline, matchesShortcut } from '@/lib/desktop-shortcuts';
import { useProjects } from '@/lib/use-projects';
import { AGENT_CATALOG_FALLBACK } from '@/lib/agent-catalog';
import { activeTab, findGroup, hasChat, openNewChat, pinTab, tabKey, updateTabRef, type Tab, type TabRef } from '@/lib/workspace/layout';
import { WorkspaceLinksProvider, type WorkspaceLinks } from '@/lib/workspace/links-context';
import { workspaceOfRow } from '@/lib/workspace/workspace-key';
import { useMessageStoreEntry } from '@/lib/hooks/use-message-store-entry';
import { FileTree, FileTreePane, useFileTreePane } from './file-tree';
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
 *  and sessions, from any folder. */
function useBesideLinks(): WorkspaceLinks {
  const wsRef = useWorkspaceRef();
  const groupId = useGroupId();
  return useMemo<WorkspaceLinks>(
    () => ({
      openReference: (kind: ReferenceKind, id: string) => {
        const ws = wsRef.current;
        if (kind === 'task') {
          ws.openBeside({ kind: 'task', taskId: id }, groupId);
          return true;
        }
        if (kind === 'automation') {
          ws.openBeside({ kind: 'automation', automationId: id }, groupId);
          return true;
        }
        if (!ws.chats) return false;
        ws.openBeside({ kind: 'session', instanceId: id }, groupId);
        return true;
      },
    }),
    [wsRef, groupId],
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
  const onNewChat = useCallback(
    () => wsRef.current.update((layout) => openNewChat(layout, groupId)),
    [wsRef, groupId],
  );
  return { onOpenFile, onOpenFolder, onShowChanges, onNewChat };
}

export function ChatTabBody({ tab, actionsContainer }: TabBodyProps) {
  const wsRef = useWorkspaceRef();
  const ws = useWorkspace();
  const links = useBesideLinks();
  const { onOpenFile, onOpenFolder, onShowChanges, onNewChat } = useChatOpeners();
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
        // The chat the URL names is the one in use (the last chat focused).
        focused={instanceId === ws.instanceId && !usedElsewhere}
      />
    </WorkspaceLinksProvider>
  );
}

/** A session opened from a link, in the side panel. */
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
        focused={inUse}
      />
    </WorkspaceLinksProvider>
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

export function ChangesTabBody() {
  const ws = useWorkspace();
  const openFromTool = useOpenFromTool();
  const { git, commits } = ws;
  const containerRef = useRef<HTMLDivElement>(null);
  // Side-by-side diffs need room: offered once the tab is wider than 600px,
  // like the panel was.
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => setWide(el.getBoundingClientRect().width > 600);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  if (!ws.identity.hasFolder) return <NoFolder />;

  const hasChangedSubmodule =
    (git.status?.staged.some((e) => e.is_submodule) ?? false) ||
    (git.status?.unstaged.some((e) => e.is_submodule) ?? false);
  const handleCommit = () => {
    void git.commit(git.commitMessage).then((ok) => {
      if (ok) commits.refresh();
    });
  };

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-full min-h-0 flex-col" style={{ backgroundColor: PANEL_BG }}>
        <ToolRow>
          <div className="ml-1 min-w-0 flex-1">
            <BranchInfo status={git.status} />
          </div>
          <TipButton
            label="Refresh"
            onClick={() => {
              git.refresh();
              commits.refresh();
            }}
          >
            <RefreshCw className="h-4 w-4" />
          </TipButton>
          <TipButton
            label={git.expanded.size > 0 ? 'Collapse all' : 'Expand all'}
            onClick={git.expanded.size > 0 ? git.collapseAll : git.expandAll}
          >
            {git.expanded.size > 0 ? <ChevronsDownUp className="h-4 w-4" /> : <ChevronsUpDown className="h-4 w-4" />}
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
              <GitMenuItem
                icon={<ListTree className="h-3.5 w-3.5" />}
                label={git.treeView ? 'View as list' : 'View as tree'}
                active={git.treeView}
                onClick={git.toggleTreeView}
              />
              <GitMenuItem icon={<WrapText className="h-3.5 w-3.5" />} label="Word wrap" active={git.wrapLines} onClick={git.toggleWrap} />
              <GitMenuItem
                icon={<Pilcrow className="h-3.5 w-3.5" />}
                label="Hide whitespace"
                active={git.hideWhitespace}
                onClick={git.toggleHideWhitespace}
              />
              {hasChangedSubmodule && (
                <GitMenuItem
                  icon={<FolderGit2 className="h-3.5 w-3.5" />}
                  label="Changes inside submodules"
                  active={git.expandSubmodules}
                  onClick={git.toggleExpandSubmodules}
                />
              )}
              {wide && (
                <GitMenuItem
                  icon={<Columns2 className="h-3.5 w-3.5" />}
                  label="Split diff"
                  active={git.splitView}
                  onClick={git.toggleSplitView}
                />
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </ToolRow>
        <div ref={containerRef} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-hidden">
            <GitTab
              status={git.status}
              statusLoading={git.statusLoading}
              statusError={git.statusError}
              diffs={git.diffs}
              expanded={git.expanded}
              wrapLines={git.wrapLines}
              splitView={git.splitView}
              splitDiffEnabled={wide}
              treeView={git.treeView}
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
              onOpenFile={(path, opts) => openFromTool({ kind: 'file', path, mode: 'diff' }, { preview: !opts?.newTab })}
            />
          </div>
          <ChangesHistoryPane
            commits={commits}
            wrapLines={git.wrapLines}
            splitView={git.splitView && wide}
            containerRef={containerRef}
          />
        </div>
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
  const column = pane.shown ? pane.column : null;
  return (
    <TooltipProvider delayDuration={300}>
      <div
        ref={gridRef}
        data-file-grid
        className="relative grid h-full min-h-0"
        style={{
          backgroundColor: PANEL_BG,
          gridTemplateRows: 'auto minmax(0, 1fr)',
          gridTemplateColumns: column === null ? 'minmax(0, 1fr)' : 'minmax(0, 1fr) var(--tree-width)',
          ...(column === null ? {} : { '--tree-width': `${column}px` }),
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

  useEffect(() => {
    if (files && path && mode === 'diff') files.ensureBase(path, baseRef);
  }, [files, path, mode, baseRef]);

  const anchor = scrollAnchors.get(tab.id);
  const state = fileViewState(
    {
      path,
      viewMode: mode,
      baseRef: mode === 'diff' ? baseRef : null,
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
    wsRef.current.update((l) => updateTabRef(l, tab.id, { ...ref, mode: next }));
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
            {unsaved &&
              (state.saving ? (
                <TipButton label="Saving" onClick={() => {}}>
                  <Loader2 className="h-4 w-4 animate-spin" />
                </TipButton>
              ) : (
                <TipButton
                  label={`Save (${comboInline({ code: 'KeyS', meta: true, shift: false, alt: false })})`}
                  onClick={() => void files.save(path)}
                >
                  <Save className="h-4 w-4" />
                </TipButton>
              ))}
            {(changed || inDiff) && (
              <TipButton label={inDiff ? 'Edit file' : 'View changes'} active={inDiff} onClick={() => setMode(inDiff ? 'edit' : 'diff')}>
                {inDiff ? <FileText className="h-4 w-4" /> : <GitCompareArrows className="h-4 w-4" />}
              </TipButton>
            )}
            {inDiff && (
              <>
                <TipButton label="Previous change" disabled={!diffNav || diffNav.count === 0} onClick={() => diffNav?.prev()}>
                  <ArrowUp className="h-4 w-4" />
                </TipButton>
                <TipButton label="Next change" disabled={!diffNav || diffNav.count === 0} onClick={() => diffNav?.next()}>
                  <ArrowDown className="h-4 w-4" />
                </TipButton>
              </>
            )}
            {hasRendered && !inDiff && (
              <TipButton
                label={sourceView ? (isHtml ? 'Preview' : isCsv ? 'Table view' : 'Formatted view') : 'Source view'}
                active={sourceView}
                onClick={() => setSourceView((v) => !v)}
              >
                {sourceView ? <Eye className="h-4 w-4" /> : <Code className="h-4 w-4" />}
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
                {inDiff && (
                  <GitMenuItem
                    icon={<Columns2 className="h-3.5 w-3.5" />}
                    label={diffSideBySide ? 'Switch to inline diff' : 'Switch to side-by-side diff'}
                    onClick={() => {
                      setDiffSideBySide((v) => {
                        writeFlag('vicoa:files:diff-side-by-side', !v);
                        return !v;
                      });
                    }}
                  />
                )}
                {inDiff && staged && (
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
                {(inDiff || showsLines) && <DropdownMenuSeparator />}
                <GitMenuItem
                  icon={copied === 'contents' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  label={copied === 'contents' ? 'Copied' : 'Copy file contents'}
                  onClick={() => void copy('contents')}
                />
                <GitMenuItem
                  icon={copied === 'path' ? <Check className="h-3.5 w-3.5" /> : <LinkIcon className="h-3.5 w-3.5" />}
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
      <div ref={bodyRef} className="relative col-start-1 row-start-2 flex min-h-0 min-w-0 flex-col">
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
    return () => observer.disconnect();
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
