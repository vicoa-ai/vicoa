'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import hljs from 'highlight.js';
import { Download, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { FileViewState } from './use-files-tab';
import type { OpenApp } from './rpc';
import type { DiffNav } from './diff-editor';
import { imageMimeType, isHtmlPath, isMarkdownPath, languageForFile } from './file-icon';
import { HtmlPreview } from './html-preview';
import { FileTypeIcon } from './file-type-icon';
import { MarkdownPreview } from './markdown-preview';
import { PANEL_BG, SCROLL_STYLE } from './styles';
import { SCROLL_PERSIST_MS } from './cm-scroll';
import { useOpenIn } from './use-open-in';

// CodeMirror is loaded only when a file is actually edited, keeping it out of
// the panel's initial bundle.
const FileEditor = dynamic(() => import('./file-editor').then((m) => m.FileEditor), {
  ssr: false,
  loading: () => <div className="h-full w-full" style={{ backgroundColor: PANEL_BG }} />,
});

// The @codemirror/merge diff surface is likewise loaded only when a tab enters
// diff mode.
const DiffEditor = dynamic(() => import('./diff-editor').then((m) => m.DiffEditor), {
  ssr: false,
  loading: () => <div className="h-full w-full" style={{ backgroundColor: PANEL_BG }} />,
});

// The live-preview markdown editor (CodeMirror + syntax-hiding decorations) is
// loaded only when an editable markdown file is shown in formatted mode.
const MarkdownLiveEditor = dynamic(
  () => import('./markdown-live-editor').then((m) => m.MarkdownLiveEditor),
  {
    ssr: false,
    loading: () => <div className="h-full w-full" style={{ backgroundColor: PANEL_BG }} />,
  },
);

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? path : path.slice(i + 1);
}

/**
 * What a tab shows when Vicoa has no way to render the file — the `.xlsx` the
 * agent just generated, a 40 MB log. This is the moment the user wants the
 * file *somewhere else*, so the two ways out sit right here instead of in a
 * menu: hand it to the OS's default app, or reveal it in the file manager.
 * Pure — `UnviewablePlaceholder` below supplies the apps from the machine.
 */
function UnviewableCard({
  path,
  message,
  size,
  defaultApp,
  fileManager,
  error,
  onOpen,
  onDownload,
}: {
  path: string;
  message: string;
  size?: number;
  /** The machine's rows of each kind; absent when it offers none (no machine,
   * or a daemon without `open-in`), which leaves just the message. */
  defaultApp?: OpenApp;
  fileManager?: OpenApp;
  error: string | null;
  onOpen: (appId: string) => void;
  /** Save the file to this device. Absent when the panel can't offer it. */
  onDownload?: () => void;
}) {
  const name = basename(path);
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-4 text-center font-mono">
      <FileTypeIcon fileName={name} size={40} />
      <div className="min-w-0 max-w-full">
        <div className="truncate text-sm text-foreground">{name}</div>
        <div className="text-xs text-muted-foreground">
          {message}
          {size !== undefined && ` · ${formatBytes(size)}`}
        </div>
      </div>
      {(defaultApp || fileManager || onDownload) && (
        <div className="mt-1 flex flex-col items-center gap-1">
          {defaultApp && (
            <Button size="sm" onClick={() => onOpen(defaultApp.id)}>
              <ExternalLink />
              Open with default app
            </Button>
          )}
          {onDownload && (
            // The default app opens on the session's machine, which is no help
            // from a phone or a browser on another computer; the download is
            // the way out that always lands the file on this device.
            <Button size="sm" variant={defaultApp ? 'outline' : 'default'} onClick={onDownload}>
              <Download />
              Download
            </Button>
          )}
          {fileManager && (
            <Button
              size="sm"
              variant="link"
              className="text-xs font-normal text-muted-foreground"
              onClick={() => onOpen(fileManager.id)}
            >
              Reveal in {fileManager.label}
            </Button>
          )}
        </div>
      )}
      {error && <div className="text-[11px] text-red-600 dark:text-red-400">{error}</div>}
    </div>
  );
}

/** {@link UnviewableCard} wired to the session's machine — the same daemon
 * RPCs as the "Open in ▾" menu, so an old daemon degrades to the message. */
function UnviewablePlaceholder({
  path,
  message,
  size,
  machineId,
  cwd,
  onDownload,
}: {
  path: string;
  message: string;
  size?: number;
  machineId: string | null;
  cwd: string | null;
  onDownload?: () => void;
}) {
  const noop = useCallback(() => {}, []);
  const { apps, error, setError, openWith } = useOpenIn({ machineId, cwd, path }, noop);
  return (
    <UnviewableCard
      path={path}
      message={message}
      size={size}
      defaultApp={apps.find((app) => app.kind === 'default')}
      fileManager={apps.find((app) => app.kind === 'file-manager')}
      error={error}
      onOpen={(appId) => {
        setError(null);
        openWith(appId);
      }}
      onDownload={onDownload}
    />
  );
}

/** A project video, streamed from the session's machine: straight off disk
 * when that is this desktop, through the cloud relay otherwise. Either way the
 * player gets Range requests, so a long recording seeks without loading the
 * whole file. No URL (an older server), or a codec the browser can't decode,
 * falls back to the open-elsewhere card. */
function VideoPreview({
  path,
  url,
  size,
  machineId,
  cwd,
  onDownload,
}: {
  path: string;
  url: string | undefined;
  size: number;
  machineId: string | null;
  cwd: string | null;
  onDownload?: () => void;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);

  if (!url || failed) {
    return (
      <UnviewablePlaceholder
        path={path}
        message="Can't play this video here"
        size={size}
        machineId={machineId}
        cwd={cwd}
        onDownload={onDownload}
      />
    );
  }
  return (
    <div className={`flex flex-col items-center justify-center h-full p-4 gap-3 overflow-auto ${SCROLL_STYLE}`}>
      <video
        src={url}
        controls
        preload="metadata"
        className="max-w-full max-h-[90%] rounded bg-black"
        onError={() => setFailed(true)}
      />
      <div className="text-xs text-muted-foreground font-mono">{formatBytes(size)}</div>
    </div>
  );
}

function ErrorMessage({ code }: { code: string }) {
  const messageByCode: Record<string, string> = {
    path_not_found: 'File no longer exists',
    permission_denied: 'Permission denied',
    outside_project: 'Path is outside the project',
    too_large: 'File is too large to preview',
    no_handler: 'Update the daemon on this machine to browse files',
    target_disconnected: 'Machine is offline',
    timeout: 'Request timed out',
    not_connected: 'Not connected',
  };
  return (
    <div className="flex items-center justify-center h-full text-sm text-muted-foreground font-mono px-4 text-center">
      {messageByCode[code] || `Could not load file (${code})`}
    </div>
  );
}

export function FileViewer({
  state,
  wrap,
  markdownSource = false,
  htmlSource = false,
  diffSideBySide = false,
  revealLine,
  onRevealed,
  onDraftChange,
  onSave,
  onScrollAnchor,
  onDiffNav,
  machineId = null,
  cwd = null,
  onDownload,
}: {
  state: FileViewState;
  wrap: boolean;
  markdownSource?: boolean;
  /** Show an HTML file as its source instead of the rendered page. */
  htmlSource?: boolean;
  /** The session's machine and project directory — lets a file Vicoa can't
   * render offer "open with default app" / "reveal" on that machine. Either
   * `null` (no machine, or not wired) hides those. */
  machineId?: string | null;
  cwd?: string | null;
  /** Save the open file, whole, to this device. Offered on the cards for a
   * file Vicoa can't preview here (too large, binary, a video that won't
   * play), where the user's next step is to get the file out. */
  onDownload?: () => void;
  /** In diff mode, lay the editor out as two side-by-side panes instead of the
   * single inline diff. */
  diffSideBySide?: boolean;
  onDraftChange?: (content: string) => void;
  onSave?: () => void;
  /** Report the top scroll anchor of the current surface so the panel can
   * remember it per tab. Wired for the editor, diff and read-only source
   * surfaces; rendered previews (no line mapping) don't participate. */
  onScrollAnchor?: (path: string, line: number, offset: number) => void;
  /** Jump to a 1-based line and keep it centred — a file link clicked in the
   * chat. The `nonce` re-fires it for the same line, and re-applying it on a
   * tab that is already open is the whole point (the `initialScroll*` anchors
   * are read once, at mount). Honoured by the two source surfaces; a rendered
   * markdown preview has no lines to jump to. */
  revealLine?: { line: number; nonce: number };
  /** Fired once the jump has happened, so the panel can drop the request. */
  onRevealed?: () => void;
  /** Publishes the diff surface's change-navigation handle to the panel (only
   * meaningful in diff mode; `null` on any other surface / teardown). */
  onDiffNav?: (nav: DiffNav | null) => void;
}) {
  if (state.loading) {
    return (
      <div className="h-full p-3 space-y-2 animate-pulse">
        <div className="h-3 w-48 rounded-full bg-muted" />
        <div className="h-3 w-64 rounded-full bg-muted/70" />
        <div className="h-3 w-40 rounded-full bg-muted/50" />
        <div className="h-3 w-56 rounded-full bg-muted/70" />
        <div className="h-3 w-44 rounded-full bg-muted" />
        <div className="h-3 w-52 rounded-full bg-muted/50" />
        <div className="h-3 w-40 rounded-full bg-muted/70" />
        <div className="h-3 w-60 rounded-full bg-muted" />
        <div className="h-3 w-36 rounded-full bg-muted/70" />
        <div className="h-3 w-48 rounded-full bg-muted/50" />
      </div>
    );
  }
  if (state.error === 'too_large') {
    return (
      <UnviewablePlaceholder
        path={state.path}
        message="Too large to preview here"
        machineId={machineId}
        cwd={cwd}
        onDownload={onDownload}
      />
    );
  }
  if (state.error) {
    return <ErrorMessage code={state.error} />;
  }
  const result = state.result;
  if (!result) return <ErrorMessage code="unknown" />;

  if (result.mime_type?.startsWith('video/')) {
    return (
      <VideoPreview
        path={state.path}
        url={result.stream_url}
        size={result.size}
        machineId={machineId}
        cwd={cwd}
        onDownload={onDownload}
      />
    );
  }

  if (result.is_binary && result.encoding === 'base64') {
    const mime = imageMimeType(state.path) ?? 'application/octet-stream';
    return (
      <div className={`flex flex-col items-center justify-center h-full p-4 gap-3 overflow-auto ${SCROLL_STYLE}`}>
        <img
          src={`data:${mime};base64,${result.content}`}
          alt={basename(state.path)}
          className="max-w-full max-h-[90%] object-contain"
        />
        <div className="text-xs text-muted-foreground font-mono">{formatBytes(result.size)}</div>
      </div>
    );
  }

  if (result.is_binary) {
    return (
      <UnviewablePlaceholder
        path={state.path}
        message="No preview available"
        size={result.size}
        machineId={machineId}
        cwd={cwd}
        onDownload={onDownload}
      />
    );
  }

  const isSvg = state.path.toLowerCase().endsWith('.svg');
  if (isSvg) {
    return (
      <div className={`flex flex-col items-center justify-center h-full p-4 gap-3 overflow-auto ${SCROLL_STYLE}`}>
        <img
          src={`data:image/svg+xml,${encodeURIComponent(result.content)}`}
          alt={basename(state.path)}
          className="max-w-full max-h-[90%] object-contain"
        />
        <div className="text-xs text-muted-foreground font-mono">{formatBytes(result.size)}</div>
      </div>
    );
  }

  // Diff mode: the editable working-tree-vs-HEAD diff. Takes precedence over the
  // markdown preview (a change is shown as a source diff, not rendered). Falls
  // through to the editor/source surfaces below when the baseline can't back a
  // diff — while loading it shows a skeleton; on error (binary/truncated/old
  // daemon) it just renders the editor so editing keeps working, and the
  // read-only inline diff stays available in the Changes tab.
  if (state.viewMode === 'diff') {
    const base = state.base;
    if (base == null || base.loading) {
      return (
        <div className="h-full p-3 space-y-2 animate-pulse">
          <div className="h-3 w-40 rounded-full bg-muted" />
          <div className="h-3 w-56 rounded-full bg-muted/70" />
          <div className="h-3 w-32 rounded-full bg-muted/50" />
          <div className="h-3 w-48 rounded-full bg-muted/70" />
          <div className="h-3 w-44 rounded-full bg-muted" />
        </div>
      );
    }
    if (base.error === null && state.editing && state.draft != null) {
      return (
        <DiffEditor
          path={state.path}
          original={base.content}
          value={state.draft}
          sideBySide={diffSideBySide}
          wrap={wrap}
          initialScrollLine={state.scrollLine}
          initialScrollOffset={state.scrollOffset}
          onScrollAnchor={onScrollAnchor}
          onDiffNav={onDiffNav}
          onChange={onDraftChange ?? (() => {})}
          onSave={onSave ?? (() => {})}
        />
      );
    }
    // else fall through to the editor (editable) / read-only source below.
  }

  if (isHtmlPath(basename(state.path)) && !htmlSource && state.viewMode !== 'diff') {
    return <HtmlPreview content={state.draft ?? result.content} path={state.path} machineId={machineId} cwd={cwd} />;
  }

  if (isMarkdownPath(basename(state.path)) && !markdownSource) {
    // Editable markdown → the live-preview editor: edit the rendered document in
    // place, no source↔preview toggle. The buffer stays exact markdown, so the
    // same draft/save engine drives it. Non-editable markdown (truncated file /
    // old daemon → no draft) falls back to the read-only rendered preview.
    if (state.editing && state.draft != null) {
      return (
        <MarkdownLiveEditor
          path={state.path}
          value={state.draft}
          wrap={wrap}
          initialScrollLine={state.scrollLine}
          initialScrollOffset={state.scrollOffset}
          onScrollAnchor={onScrollAnchor}
          onChange={onDraftChange ?? (() => {})}
          onSave={onSave ?? (() => {})}
        />
      );
    }
    return (
      <div className="h-full overflow-auto custom-scrollbar">
        <MarkdownPreview content={result.content} />
        {result.truncated && (
          <div className="sticky bottom-0 left-0 right-0 bg-amber-100 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 text-xs px-3 py-2 text-center font-mono">
            Showing first 1.00 MB of {formatBytes(result.size)}
          </div>
        )}
      </div>
    );
  }

  // Source view. In edit mode this is the CodeMirror editor over the draft;
  // otherwise the read-only highlighted table.
  if (state.editing) {
    return (
      <FileEditor
        path={state.path}
        value={state.draft ?? result.content}
        wrap={wrap}
        initialScrollLine={state.scrollLine}
        initialScrollOffset={state.scrollOffset}
        revealLineRequest={revealLine}
        onRevealed={onRevealed}
        onScrollAnchor={onScrollAnchor}
        onChange={onDraftChange ?? (() => {})}
        onSave={onSave ?? (() => {})}
      />
    );
  }

  return (
    <TextFileBody
      result={result}
      path={state.path}
      wrap={wrap}
      initialScrollLine={state.scrollLine}
      initialScrollOffset={state.scrollOffset}
      revealLine={revealLine}
      onRevealed={onRevealed}
      onScrollAnchor={onScrollAnchor}
    />
  );
}

function TextFileBody({
  result,
  path,
  wrap,
  initialScrollLine,
  initialScrollOffset,
  revealLine,
  onRevealed,
  onScrollAnchor,
}: {
  result: NonNullable<FileViewState['result']>;
  path: string;
  wrap: boolean;
  initialScrollLine?: number;
  initialScrollOffset?: number;
  revealLine?: { line: number; nonce: number };
  onRevealed?: () => void;
  onScrollAnchor?: (path: string, line: number, offset: number) => void;
}) {
  const lines = result.content.split('\n');
  const language = languageForFile(basename(path));
  const scrollRef = useRef<HTMLDivElement>(null);
  const onScrollAnchorRef = useRef(onScrollAnchor);
  onScrollAnchorRef.current = onScrollAnchor;

  const highlighted = useMemo(() => {
    if (!language) return null;
    if (!hljs.getLanguage(language)) return null;
    try {
      return lines.map((line) => hljs.highlight(line, { language, ignoreIllegals: true }).value);
    } catch {
      return null;
    }
  }, [lines, language]);

  // Restore the last anchor for this file, then remember it as the user scrolls.
  // Keyed on `path` so switching files re-applies the new tab's anchor; the top
  // line is read from the row under the container's top edge (each row carries
  // its 1-based line via `data-line`), plus how far it's scrolled above.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (initialScrollLine && initialScrollLine > 1) {
      const row = el.querySelector<HTMLElement>(`[data-line="${initialScrollLine}"]`);
      if (row) {
        el.scrollTop =
          row.getBoundingClientRect().top -
          el.getBoundingClientRect().top +
          el.scrollTop +
          (initialScrollOffset ?? 0);
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: { line: number; offset: number } | null = null;
    const readTopAnchor = (): { line: number; offset: number } | null => {
      const rect = el.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + 4, rect.top + 1);
      const rowEl = hit?.closest<HTMLElement>('[data-line]');
      const line = rowEl ? Number(rowEl.dataset.line) : NaN;
      if (!Number.isFinite(line)) return null;
      const offset = rowEl ? Math.max(0, Math.round(rect.top - rowEl.getBoundingClientRect().top)) : 0;
      return { line, offset };
    };
    const onScroll = () => {
      // Read on the current (still-old) DOM immediately; debounce only the report
      // so a scroll-then-switch flushes the right value for the right file.
      const anchor = readTopAnchor();
      if (anchor == null) return;
      pending = anchor;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (pending != null) {
          onScrollAnchorRef.current?.(path, pending.line, pending.offset);
          pending = null;
        }
      }, SCROLL_PERSIST_MS);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      clearTimeout(timer);
      el.removeEventListener('scroll', onScroll);
      if (pending != null) onScrollAnchorRef.current?.(path, pending.line, pending.offset);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  // Jump to a requested line (a file link clicked in the chat), centred so the
  // surrounding code is visible. Keyed on the nonce so clicking the same link
  // twice re-centres, and so it fires on mount for a freshly-opened tab too.
  const revealNonce = revealLine?.nonce;
  const onRevealedRef = useRef(onRevealed);
  onRevealedRef.current = onRevealed;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !revealLine) return;
    const row = el.querySelector<HTMLElement>(`[data-line="${revealLine.line}"]`);
    if (!row) return;
    const top =
      row.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
    el.scrollTop = Math.max(0, top - el.clientHeight / 3);
    onRevealedRef.current?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealNonce, path]);

  return (
    <div ref={scrollRef} className={`h-full overflow-auto font-mono text-xs ${SCROLL_STYLE}`}>
      <table className="w-full border-separate border-spacing-0">
        <tbody>
          {lines.map((line, idx) => (
            <tr key={idx} data-line={idx + 1}>
              <td className="w-[3.5rem] min-w-[3.5rem] text-right pr-3 select-none text-muted-foreground/70 sticky left-0 bg-panel tabular-nums align-top">
                {idx + 1}
              </td>
              <td className={wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'}>
                {highlighted ? (
                  <span
                    className="hljs-line"
                    dangerouslySetInnerHTML={{ __html: highlighted[idx] || '&nbsp;' }}
                  />
                ) : (
                  <span>{line || ' '}</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {result.truncated && (
        <div className="sticky bottom-0 left-0 right-0 bg-amber-100 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 text-xs px-3 py-2 text-center font-mono">
          Showing first 1.00 MB of {formatBytes(result.size)}
        </div>
      )}
    </div>
  );
}
