'use client';

import { useCallback, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { AlertTriangle, Check, ChevronRight, Loader2, RotateCcw } from 'lucide-react';
import { NO_DRAG } from '@/lib/app-region';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Collapse, CollapseOf } from '@/components/ui/collapse';
import { useChanged } from '@/lib/hooks/use-changed';
import { cn } from '@/lib/utils';
import { CommitsSection } from './commits-section';
import type { OpenFile } from './file-tabs';
import type { FileDownloadStatus } from './use-file-download';
import type { useCommits } from './use-commits';
import { TAB_SCROLL_STYLE } from './styles';

// Pieces the files/git panel is built from, shared with the workspace's
// Changes, Files and file tabs.

export function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? path : path.slice(i + 1);
}

export function saveErrorMessage(code: string): string {
  const byCode: Record<string, string> = {
    permission_denied: 'permission denied',
    write_failed: 'write failed on the machine',
    not_a_file: 'not a regular file',
    outside_project: 'path is outside the project',
    target_disconnected: 'machine is offline',
    not_connected: 'not connected',
    no_handler: 'update the daemon on this machine to edit files',
    timeout: 'request timed out',
  };
  return byCode[code] ?? code;
}

/** Icon button with a radix tooltip label. `active` gives the on-state tint.
 *  Must render inside a TooltipProvider. */
export function TipButton({
  label,
  active = false,
  disabled = false,
  side = 'bottom',
  extraClass = '',
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  side?: 'top' | 'bottom' | 'left' | 'right';
  extraClass?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          onClick={onClick}
          disabled={disabled}
          className={`p-1 rounded transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent ${active ? 'bg-foreground/[0.1] text-foreground' : 'text-muted-foreground'} ${extraClass}`}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent
        side={side}
        className="bg-menu text-menu-foreground border border-menu-border shadow-md"
      >
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

/** One row of a toolbar's overflow menu: icon + label, plus a check when the
 *  toggle is on. Omit `active` for plain action rows. */
export function GitMenuItem({
  icon,
  label,
  active,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  active?: boolean;
  onClick: () => void;
}) {
  const ticked = useChanged(active ?? false);
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-xs text-foreground hover:bg-foreground/[0.06] dark:hover:bg-foreground/10"
    >
      <span className="text-muted-foreground">{icon}</span>
      <span className="flex-1">{label}</span>
      {active && <Check className={cn('h-3.5 w-3.5 text-foreground', ticked && 'motion-pop-in')} />}
    </button>
  );
}

/** The open file's project-relative path as clickable folder crumbs + filename.
 *  A path too long for the row is scrolled to its end, so the filename is what
 *  stays visible. Folder crumbs reveal that folder. */
export function FileBreadcrumb({
  path,
  onOpenDir,
}: {
  path: string;
  onOpenDir: (dirPath: string) => void;
}) {
  const segments = path.split('/').filter(Boolean);
  const scrollerRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const toEnd = () => {
      el.scrollLeft = el.scrollWidth;
    };
    toEnd();
    const observer = new ResizeObserver(toEnd);
    observer.observe(el);
    return () => observer.disconnect();
  }, [path]);
  return (
    <div
      ref={scrollerRef}
      className={`flex min-w-0 flex-1 items-center overflow-x-auto ${TAB_SCROLL_STYLE}`}
      style={NO_DRAG}
    >
      <div className="flex items-center gap-1 whitespace-nowrap text-xs font-mono">
        {segments.map((seg, i) => {
          const isLast = i === segments.length - 1;
          const dirPath = segments.slice(0, i + 1).join('/');
          return (
            <span key={dirPath} className="flex items-center gap-1">
              {i > 0 && <span className="flex-shrink-0 text-muted-foreground/50">›</span>}
              {isLast ? (
                <span className="text-foreground" title={path}>{seg}</span>
              ) : (
                <button
                  type="button"
                  onClick={() => onOpenDir(dirPath)}
                  className="flex-shrink-0 cursor-pointer text-muted-foreground hover:text-foreground"
                  title={`Reveal ${dirPath}`}
                >
                  {seg}
                </button>
              )}
            </span>
          );
        })}
      </div>
    </div>
  );
}

export function DownloadBanner({
  download,
  onCancel,
  onDismiss,
}: {
  download: FileDownloadStatus;
  onCancel: () => void;
  onDismiss: () => void;
}) {
  return (
    <>
      <CollapseOf value={download.kind === 'downloading' ? download : null} className="flex-shrink-0">
        {({ path, received, total }) => (
          <div className="flex items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5 text-xs text-foreground flex-shrink-0">
            <Loader2 className="h-3.5 w-3.5 flex-shrink-0 animate-spin" />
            <span className="min-w-0 flex-1 truncate">
              Downloading {basename(path)}
              {total ? ` · ${Math.floor((received / total) * 100)}%` : '…'}
            </span>
            <button
              onClick={onCancel}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted"
            >
              Cancel
            </button>
          </div>
        )}
      </CollapseOf>
      <CollapseOf value={download.kind === 'error' ? download : null} className="flex-shrink-0">
        {({ path, message }) => (
          <div className="flex items-center gap-2 border-b border-red-300 bg-red-100 px-3 py-1.5 text-xs text-red-900 flex-shrink-0 dark:border-red-500/40 dark:bg-red-950/40 dark:text-red-200">
            <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0" />
            <span className="min-w-0 flex-1">
              Couldn’t download {basename(path)}: {message}
            </span>
            <button
              onClick={onDismiss}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-red-500/20"
            >
              Dismiss
            </button>
          </div>
        )}
      </CollapseOf>
    </>
  );
}

/** The strips above an open file: changed on disk under an edit (Reload /
 *  Overwrite), a failed save, and a download in progress or failed. */
export function FileBanners({
  file,
  onReload,
  onOverwrite,
  download,
  onCancelDownload,
  onDismissDownload,
}: {
  file: OpenFile;
  onReload: () => void;
  onOverwrite: () => void;
  download: FileDownloadStatus;
  onCancelDownload: () => void;
  onDismissDownload: () => void;
}) {
  return (
    <>
      <Collapse open={file.editing && file.externalChange} className="flex-shrink-0">
        <div className="flex items-center gap-2 border-b border-amber-300 bg-amber-100 px-3 py-1.5 text-xs text-amber-900 flex-shrink-0 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0" />
          <span className="min-w-0 flex-1">This file changed on disk since you opened it.</span>
          <button
            onClick={onReload}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-amber-500/20"
          >
            <RotateCcw className="h-3 w-3" /> Reload
          </button>
          <button
            onClick={onOverwrite}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-amber-500/20"
          >
            Overwrite
          </button>
        </div>
      </Collapse>
      <CollapseOf value={file.saveError} className="flex-shrink-0">
        {(error) => (
          <div className="flex items-center gap-2 border-b border-red-300 bg-red-100 px-3 py-1.5 text-xs text-red-900 flex-shrink-0 dark:border-red-500/40 dark:bg-red-950/40 dark:text-red-200">
            <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0" />
            <span className="min-w-0 flex-1">Couldn’t save: {saveErrorMessage(error)}</span>
          </div>
        )}
      </CollapseOf>
      <DownloadBanner download={download} onCancel={onCancelDownload} onDismiss={onDismissDownload} />
    </>
  );
}

/** The collapsible, resizable commit history pinned under the working-tree
 *  changes. `containerRef` is the column it shares, which caps its height so a
 *  sliver of the changes above always stays. */
export function ChangesHistoryPane({
  commits,
  wrapLines,
  splitView,
  containerRef,
}: {
  commits: ReturnType<typeof useCommits>;
  wrapLines: boolean;
  splitView: boolean;
  containerRef: RefObject<HTMLDivElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const [height, setHeight] = useState(260);
  const draggingRef = useRef(false);
  const onResize = useCallback(
    (event: React.PointerEvent) => {
      event.preventDefault();
      draggingRef.current = true;
      const startY = event.clientY;
      const startH = height;
      const move = (e: PointerEvent) => {
        if (!draggingRef.current) return;
        const delta = startY - e.clientY; // drag up grows the pane
        // Cap to the split container so the pane can grow to nearly the full
        // height (leaving a sliver of the working-tree view) without
        // overflowing it.
        const container = containerRef.current?.clientHeight ?? 0;
        const maxH = container > 0 ? container - 56 : 2000;
        setHeight(Math.max(120, Math.min(startH + delta, maxH)));
      };
      const up = () => {
        draggingRef.current = false;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    },
    [height, containerRef],
  );

  return (
    <div className="flex flex-shrink-0 flex-col border-t border-border">
      {open && (
        <div
          onPointerDown={onResize}
          className="group h-1.5 cursor-row-resize"
          aria-label="Resize commits"
          style={NO_DRAG}
        >
          <div className="h-px w-full bg-border transition-colors group-hover:bg-muted-foreground/60" />
        </div>
      )}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        style={NO_DRAG}
        className="flex items-center gap-1 px-3 py-1.5 text-[11px] font-mono text-muted-foreground hover:text-foreground"
      >
        <ChevronRight className={cn('h-3 w-3 transition-transform', open && 'rotate-90')} />
        Changes History
      </button>
      <Collapse open={open}>
        <div style={{ height }} className="min-h-0">
          <CommitsSection commits={commits} wrapLines={wrapLines} splitView={splitView} />
        </div>
      </Collapse>
    </div>
  );
}
