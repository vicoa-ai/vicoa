'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ChevronsDownUp } from 'lucide-react';
import { FileTreeMenu, type TreeTarget } from '@/components/files-git-panel/file-tree-menu';
import { FileSearchResults, FileSearchRow, FilesTab } from '@/components/files-git-panel/files-tab';
import { DownloadBanner, TipButton } from '@/components/files-git-panel/panel-parts';
import { RefreshButton } from '@/components/files-git-panel/refresh-button';
import { PANEL_BG } from '@/components/files-git-panel/styles';
import { parentPath } from '@/components/files-git-panel/tree';
import { useFileDownload } from '@/components/files-git-panel/use-file-download';
import { SlidePanel } from '@/components/ui/slide-panel';
import { mentionInComposer } from '@/lib/composer-target';
import { getPref, setPref } from '@/lib/desktop-prefs';
import { matchesShortcut } from '@/lib/desktop-shortcuts';
import { useFileMentions } from '@/lib/hooks/use-file-mentions';
import { useLeaveAnimation } from '@/lib/hooks/use-leave-animation';
import { onLayoutAhead } from '@/lib/layout-motion';
import { toast } from '@/lib/toast';
import { fileMentionText } from '@/lib/user-message-parts';
import { TREE_DEFAULT_PX, treeColumnWidth } from '@/lib/workspace/file-tree-width';
import type { TabRef } from '@/lib/workspace/layout';
import { ResizeHandle } from './resize-handle';
import { useWorkspaceWidth } from './use-workspace-width';
import { useWorkspace } from './workspace-context';

/**
 * The folder's files: a search row over the tree, or over what the search
 * finds. Fills a Files tab, and the column beside an open file, which it then
 * marks (`activePath`) and keeps in view.
 */
export function FileTree({
  activePath = null,
  onOpen,
}: {
  activePath?: string | null;
  onOpen: (ref: TabRef, opts: { preview: boolean }) => void;
}) {
  const ws = useWorkspace();
  const { files, filesSnapshot, tree, identity } = ws;
  const width = useWorkspaceWidth();
  const rootRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const { files: index, isLoading: indexLoading } = useFileMentions({
    projectPath: identity.cwd ?? undefined,
    machineId: identity.machineId,
    enabled: identity.hasFolder,
  });
  const download = useFileDownload({ machineId: identity.machineId, cwd: identity.cwd });

  const { revealDir } = tree;
  useEffect(() => {
    if (!files || !activePath) return;
    const parent = parentPath(activePath);
    revealDir(parent);
    // A file made since its folder was listed: list the folder again.
    const listed = files.getSnapshot().listings.get(parent);
    const name = activePath.slice(activePath.lastIndexOf('/') + 1);
    if (Array.isArray(listed) && !listed.some((entry) => entry.name === name)) void files.fetchListing(parent);
  }, [files, activePath, revealDir]);

  // A read that failed waits for Refresh.
  const { expanded } = tree;
  useEffect(() => {
    if (!files) return;
    const { listings, listingErrors, rootError } = files.getSnapshot();
    if (!listings.has('') && rootError === null) void files.fetchListing('');
    for (const path of expanded) {
      if (!listings.has(path) && !listingErrors.has(path)) void files.fetchListing(path);
    }
  }, [files, expanded]);

  const open = (path: string, opts?: { newTab?: boolean }) =>
    onOpen({ kind: 'file', path, mode: 'edit' }, { preview: !opts?.newTab });

  const addToChat = ({ path, isDir }: TreeTarget) => {
    if (!mentionInComposer(fileMentionText(isDir ? `${path}/` : path))) {
      toast.error("Couldn't add to chat", { description: 'Open a chat that can take a message, then try again.' });
      return;
    }
    // The side panel lies over the chat on a narrow window.
    if (width !== 'wide' && ws.sideShown) ws.toggleSide();
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.repeat || !matchesShortcut(event.nativeEvent, 'find-in-page')) return;
    event.preventDefault();
    const input = rootRef.current?.querySelector<HTMLInputElement>('input[data-file-search]');
    input?.focus();
    input?.select();
  };

  return (
    <div
      ref={rootRef}
      onKeyDown={onKeyDown}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
      style={{ backgroundColor: PANEL_BG }}
    >
      <div className="flex items-center">
        <div className="min-w-0 flex-1">
          <FileSearchRow query={query} onChange={setQuery} />
        </div>
        <div className="flex h-full items-center border-b border-border/60 pr-1.5">
          <TipButton label="Collapse all" disabled={expanded.size === 0} onClick={tree.collapseAll}>
            <ChevronsDownUp className="h-3.5 w-3.5" />
          </TipButton>
          <RefreshButton onClick={ws.refreshAll} className="h-3.5 w-3.5" />
        </div>
      </div>
      <DownloadBanner download={download.status} onCancel={download.cancel} onDismiss={download.dismiss} />
      <FileTreeMenu
        machineId={identity.machineId}
        cwd={identity.cwd}
        statuses={ws.changedStatus}
        onOpenInNewTab={(path) => open(path, { newTab: true })}
        onViewChanges={(path) => onOpen({ kind: 'file', path, mode: 'diff' }, { preview: true })}
        onAddToChat={addToChat}
        onDownload={(path) => void download.start(path)}
      >
        {(menuPath) => (
          <div className="flex min-h-0 flex-1 flex-col">
            {query.trim() ? (
              <FileSearchResults
                files={index.map((f) => f.path)}
                query={query}
                loading={indexLoading}
                onOpenFile={open}
                activePath={activePath}
                menuPath={menuPath}
              />
            ) : (
              <div className="min-h-0 flex-1">
                <FilesTab
                  listings={filesSnapshot.listings}
                  expanded={expanded}
                  rootError={filesSnapshot.rootError}
                  onToggleDir={tree.toggleDir}
                  onOpenFile={open}
                  dirtyPaths={ws.dirtyPaths}
                  statuses={ws.changedStatus}
                  changedDirs={ws.changedDirs}
                  focused={tree.focused}
                  activePath={activePath}
                  menuPath={menuPath}
                />
              </div>
            )}
          </div>
        )}
      </FileTreeMenu>
    </div>
  );
}

// ── Beside an open file ─────────────────────────────────────────────────────

const OPEN_PREF = 'files:treeOpen';
const WIDTH_PREF = 'files:treeWidth';

interface TreePrefs {
  open: boolean;
  width: number;
}

const DEFAULT_PREFS: TreePrefs = { open: true, width: TREE_DEFAULT_PX };

// One choice for every file on this device, so two files side by side agree.
let prefs: TreePrefs | null = null;
const listeners = new Set<() => void>();

function readPrefs(): TreePrefs {
  if (!prefs) {
    const open = getPref<unknown>(OPEN_PREF);
    const width = getPref<unknown>(WIDTH_PREF);
    prefs = {
      open: typeof open === 'boolean' ? open : DEFAULT_PREFS.open,
      width: typeof width === 'number' && Number.isFinite(width) ? width : DEFAULT_PREFS.width,
    };
  }
  return prefs;
}

function changePrefs(change: Partial<TreePrefs>): void {
  prefs = { ...readPrefs(), ...change };
  if (change.open !== undefined) setPref(OPEN_PREF, change.open);
  if (change.width !== undefined) setPref(WIDTH_PREF, change.width);
  for (const listener of listeners) listener();
}

function subscribePrefs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** One dragged width for the tree beside a file and beside the Changes tab's
 *  diffs. */
export function useTreeWidth(): number {
  return useSyncExternalStore(subscribePrefs, () => readPrefs().width, () => DEFAULT_PREFS.width);
}

export interface FileTreePaneState {
  shown: boolean;
  /** The column's width, or null where it lies over the file instead: the
   *  tab is too narrow for both. */
  column: number | null;
  toggle: () => void;
  show: () => void;
  /** Closes a tree lying over the file; a column stays. */
  dismiss: () => void;
}

/** The tree beside the open file. Left open or closed, it stays so for every
 *  file; lying over a file, it is open only until one is picked. */
export function useFileTreePane(containerRef: React.RefObject<HTMLDivElement | null>): FileTreePaneState {
  const { open, width } = useSyncExternalStore(subscribePrefs, readPrefs, () => DEFAULT_PREFS);
  const [column, setColumn] = useState<number | null>(null);
  const [over, setOver] = useState(false);
  // Measured before paint, so a wide tab never shows a frame without the column.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const next = treeColumnWidth(el.getBoundingClientRect().width, width);
      setColumn(next);
      if (next !== null) setOver(false);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    const offAhead = onLayoutAhead(measure);
    return () => {
      observer.disconnect();
      offAhead();
    };
  }, [containerRef, width]);

  const docked = column !== null;
  const shown = docked ? open : over;
  const setShown = useCallback(
    (next: boolean) => {
      if (docked) changePrefs({ open: next });
      else setOver(next);
    },
    [docked],
  );
  return {
    shown,
    column,
    toggle: () => setShown(!shown),
    show: () => setShown(true),
    dismiss: () => setOver(false),
  };
}

/** The tree over the file, where the tab is too narrow for both. */
function TreeOverFile({ onDismiss, children }: { onDismiss: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLeaveAnimation(ref, 'parent');
  useEffect(() => ref.current?.focus(), []);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        onDismiss();
      }}
      className="absolute inset-0 z-30 col-start-1 row-start-2 flex justify-end overflow-hidden outline-none"
    >
      <div aria-hidden className="motion-backdrop absolute inset-0 bg-black/30" onClick={onDismiss} />
      <div className="motion-drawer relative flex w-[17rem] max-w-[85%] border-l border-border shadow-xl">{children}</div>
    </div>
  );
}

/** Where the pane is drawn: a tab's `data-file-grid` (see `FileTabBody`), as
 *  its second column, `--tree-width` wide. */
export function FileTreePane({
  pane,
  children,
}: {
  pane: Pick<FileTreePaneState, 'shown' | 'column' | 'dismiss'>;
  children: React.ReactNode;
}) {
  const { shown, column, dismiss } = pane;
  if (column === null) return shown ? <TreeOverFile onDismiss={dismiss}>{children}</TreeOverFile> : null;

  const startDrag = (event: React.PointerEvent) => {
    const grid = event.currentTarget.closest<HTMLElement>('[data-file-grid]');
    if (!grid) return;
    event.preventDefault();
    // Captured, or a rendered HTML page (an iframe) would swallow the moves.
    event.currentTarget.setPointerCapture(event.pointerId);
    const { right, width } = grid.getBoundingClientRect();
    let latest = column;
    const move = (e: PointerEvent) => {
      latest = treeColumnWidth(width, right - e.clientX) ?? latest;
      grid.style.setProperty('--tree-width', `${latest}px`);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (latest !== column) changePrefs({ width: latest });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  return (
    <SlidePanel
      open={shown}
      side="right"
      className="col-start-2 row-start-2 min-w-0"
      style={{ width: 'var(--tree-width)' }}
    >
      <ResizeHandle row onPointerDown={startDrag} />
      {children}
    </SlidePanel>
  );
}
