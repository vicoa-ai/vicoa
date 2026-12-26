'use client';

import { useEffect, useRef, useState, type Dispatch, type ReactNode } from 'react';
import {
  Check, ChevronDown, ChevronRight, ChevronsUpDown, Columns2, FileDiff, Files, Folder, FolderOpen, FolderTree, GitBranch, ListTodo, Maximize2,
  Minus, PanelRight, Plus, RefreshCw, Search, SquareTerminal, X,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { DEMO_FILES, type DemoFile } from './demo-content';
import { baseName, filePath, type DemoAction, type DemoDiff, type DemoState, type DemoWorktree, type PanelTab } from './demo-state';
import { runDemoCommand } from './demo-terminal';
import { Code, countDiff, DiffCount, DiffLines, EDITOR, FileIcon, useTyped } from './parts';

type PanelProps = { worktree: DemoWorktree; state: DemoState; dispatch: Dispatch<DemoAction> };

const ICON = 'size-3.5 shrink-0 text-foreground/75';

/** Under the picked line of a diff: what you want to say about it. */
function CommentBox({ typing, onDone }: { typing?: string; onDone: (comment: string) => void }) {
  const [text, setText] = useState('');
  useTyped(typing, setText);
  return (
    <form
      className="site-rise sticky left-10 my-1.5 flex w-[min(20rem,calc(100%-3rem))] items-center rounded-full border border-border bg-composer py-1 pl-3.5 pr-1 font-sans text-xs text-foreground shadow-lg"
      onSubmit={(e) => {
        e.preventDefault();
        onDone(text.trim());
      }}
    >
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        aria-label="Comment"
        placeholder="Add optional comment"
        className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground/60"
      />
      <button type="submit" aria-label="Add to chat" data-tour="comment-done" className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground">
        <Check className="size-3.5" />
      </button>
    </form>
  );
}

function ChangedFile({ diff, open, worktree, state, dispatch, onToggle }: PanelProps & { diff: DemoDiff; open: boolean; onToggle: () => void }) {
  const picked = state.selection?.kind === 'line' && state.selection.path === diff.path ? state.selection.line : null;
  return (
    <div className="group/file">
      <div className="flex items-center transition-colors hover:bg-foreground/[0.04]">
        <button type="button" aria-expanded={open} onClick={onToggle} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-2 pl-3 text-left">
          <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
          <span className="shrink-0">{baseName(diff.path)}</span>
          <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">{diff.path.slice(0, diff.path.lastIndexOf('/'))}</span>
        </button>
        <button
          type="button"
          aria-label={`${diff.staged ? 'Unstage' : 'Stage'} ${baseName(diff.path)}`}
          onClick={() => dispatch({ type: 'stage', worktree: worktree.id, path: diff.path })}
          className="mx-1.5 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-foreground/10 hover:text-foreground focus-visible:opacity-100 group-hover/file:opacity-100"
        >
          {diff.staged ? <Minus className="size-3" /> : <Plus className="size-3" />}
        </button>
        <span className="shrink-0 pr-8"><DiffCount {...countDiff(diff)} /></span>
      </div>
      <div className={cn('grid transition-[grid-template-rows] duration-300', open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')}>
        <div className="overflow-hidden">
          <DiffLines
            diff={diff}
            picked={picked}
            onPick={(line) => dispatch({ type: 'select', selection: picked === line ? null : { kind: 'line', path: diff.path, line } })}
            below={
              <CommentBox
                typing={state.typing?.field === 'comment' ? state.typing.text : undefined}
                onDone={(comment) => {
                  const text = picked === null ? '' : diff.lines[picked].text.trim();
                  dispatch({ type: 'quote', quote: { text: `${baseName(diff.path)}: ${text}`, comment: comment || undefined } });
                }}
              />
            }
          />
        </div>
      </div>
    </div>
  );
}

function ChangesTab(props: PanelProps) {
  const { worktree, state, dispatch } = props;
  const [message, setMessage] = useState('');
  const [history, setHistory] = useState(false);
  // Every edit opens itself until someone folds it; new files start folded.
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());
  useTyped(state.typing?.field === 'commit' ? state.typing.text : undefined, setMessage);
  const { diffs } = worktree;
  const selected = state.selection?.kind === 'line' ? state.selection.path : null;
  const groups: [string, DemoDiff[]][] = [
    ['Staged', diffs.filter((d) => d.staged)],
    ['Unstaged', diffs.filter((d) => !d.staged && !d.isNew)],
    ['Untracked', diffs.filter((d) => !d.staged && d.isNew)],
  ];
  return (
    <>
      <div className="flex h-9 shrink-0 items-center gap-3 border-b border-border px-3.5">
        <span className="flex items-center gap-1">Uncommitted<ChevronDown className="size-3 text-muted-foreground" /></span>
        <span className="flex min-w-0 flex-1 items-center gap-1.5"><GitBranch className="size-3.5 shrink-0" /><span className="truncate">{worktree.branch}</span></span>
        <RefreshCw aria-hidden className={ICON} />
        <ChevronsUpDown aria-hidden className={ICON} />
        <Columns2 aria-hidden className={ICON} />
        <FolderTree aria-hidden className={ICON} />
      </div>
      <form
        className="shrink-0 space-y-1.5 border-b border-border p-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (diffs.length === 0) return;
          dispatch({ type: 'commit', worktree: worktree.id, message });
          setMessage('');
        }}
      >
        <input
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          aria-label="Commit message"
          placeholder="Commit message"
          className="block w-full rounded-md bg-foreground/[0.07] px-2.5 py-1.5 outline-none placeholder:text-muted-foreground/60"
        />
        <button
          type="submit"
          data-tour="commit"
          disabled={!message.trim() || diffs.length === 0}
          className="w-full cursor-pointer rounded-md bg-primary py-1.5 text-primary-foreground transition-[background-color,color,opacity] disabled:cursor-default disabled:bg-foreground/[0.05] disabled:text-muted-foreground/60"
        >
          Commit
        </button>
      </form>
      <div className="site-bare min-h-0 flex-1 overflow-y-auto">
        {diffs.length === 0 && <p className="site-fade px-3.5 py-3 text-muted-foreground">Nothing left to commit.</p>}
        {groups.map(([name, files]) =>
          files.length === 0 ? null : (
            <div key={name}>
              <p className="bg-card/60 px-3.5 py-1.5 text-[11px]">{name} · {files.length}</p>
              {files.map((diff) => (
                <div key={diff.path} className="site-rise">
                  <ChangedFile
                    {...props}
                    diff={diff}
                    open={selected === diff.path || (!diff.isNew || files.length === 1) !== flipped.has(diff.path)}
                    onToggle={() =>
                      setFlipped((prev) => {
                        const next = new Set(prev);
                        if (!next.delete(diff.path)) next.add(diff.path);
                        return next;
                      })
                    }
                  />
                </div>
              ))}
            </div>
          ),
        )}
      </div>
      <div className="shrink-0 border-t border-border">
        <button type="button" aria-expanded={history} onClick={() => setHistory(!history)} className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-[11px] transition-colors hover:bg-foreground/[0.04]">
          <ChevronRight className={cn('size-3 text-muted-foreground transition-transform', history && 'rotate-90')} />
          Changes History
          {worktree.commits.length > 0 && <span key={worktree.commits.length} className="site-pop text-muted-foreground">{worktree.commits.length}</span>}
        </button>
        {history && (
          <div className="site-rise space-y-1.5 px-3 pb-2.5 pl-8 text-[11px] text-muted-foreground">
            {worktree.commits.map((commit) => <p key={commit}>{commit}</p>)}
            {worktree.commits.length === 0 && <p>No commits yet.</p>}
          </div>
        )}
      </div>
    </>
  );
}

type TreeRow = { path: string; name: string; depth: number; folder: boolean };

/** Folders and files of the demo project, in the order the tree draws them. */
export function treeRows(files: DemoFile[], folded: ReadonlySet<string> = new Set()): TreeRow[] {
  const rows: TreeRow[] = [];
  const known = new Set<string>();
  const sorted = [...files].sort((a, b) => Number(!a.path.includes('/')) - Number(!b.path.includes('/')) || a.path.localeCompare(b.path));
  for (const { path } of sorted) {
    const parts = path.split('/');
    const parents = parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
    parents.forEach((folder, depth) => {
      if (known.has(folder) || parents.slice(0, depth).some((p) => folded.has(p))) return;
      known.add(folder);
      rows.push({ path: folder, name: parts[depth], depth, folder: true });
    });
    if (!parents.some((p) => folded.has(p))) rows.push({ path, name: baseName(path), depth: parents.length, folder: false });
  }
  return rows;
}

function FileTab({ path, worktree, dispatch }: PanelProps & { path: string }) {
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set(['backend']));
  const files = DEMO_FILES[worktree.project];
  const file = files.find((f) => f.path === path);
  const change = (p: string) => worktree.diffs.find((d) => d.path === p);
  const touched = (folder: string) => worktree.diffs.some((d) => d.path.startsWith(`${folder}/`));
  return (
    <>
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-3">
        <span className="min-w-0 flex-1 truncate text-foreground/70 [direction:rtl]">
          <bdi>{path.split('/').slice(0, -1).map((p) => `${p} › `)}<span className="text-foreground">{baseName(path)}</span></bdi>
        </span>
        <FileDiff aria-hidden className={cn(ICON, 'mx-1')} />
        <FolderTree aria-hidden className={ICON} />
      </div>
      <div className="flex min-h-0 flex-1">
        <div key={path} className={cn('site-bare site-fade min-w-0 flex-1 overflow-auto py-1.5', EDITOR)}>
          <div className="w-max min-w-full">
            {(file?.code ?? '').split('\n').map((line, i) => (
              <div key={i} className="flex whitespace-pre pr-3">
                <span className="w-9 shrink-0 select-none pr-3 text-right opacity-45">{i + 1}</span>
                <span><Code code={line || ' '} /></span>
              </div>
            ))}
          </div>
        </div>
        <div className="site-bare w-[192px] shrink-0 overflow-y-auto border-l border-border">
          <p className="flex h-8 items-center gap-2 border-b border-border px-2.5 text-muted-foreground/60"><Search className="size-3.5" />Search files</p>
          <div className="py-1.5">
            {treeRows(files, folded).map((row) => {
              const diff = row.folder ? undefined : change(row.path);
              const closed = folded.has(row.path);
              const color = diff ? (diff.isNew ? 'text-success' : 'text-warning') : row.folder && touched(row.path) ? 'text-warning/85' : undefined;
              return (
                <button
                  key={row.path}
                  type="button"
                  data-tour={`tree:${row.path}`}
                  onClick={() => {
                    if (!row.folder) return dispatch({ type: 'open-tab', tab: `file:${row.path}` });
                    const next = new Set(folded);
                    if (!next.delete(row.path)) next.add(row.path);
                    setFolded(next);
                  }}
                  style={{ paddingLeft: 8 + row.depth * 8 }}
                  className={cn('flex w-full cursor-pointer items-center gap-1.5 py-[3px] pr-2 text-left transition-colors hover:bg-foreground/[0.06]', row.path === path && 'bg-foreground/10', color)}
                >
                  {row.folder ? (
                    <>
                      <ChevronRight className={cn('size-3 shrink-0 text-muted-foreground transition-transform', !closed && 'rotate-90')} />
                      {closed ? <Folder className="size-3.5 shrink-0" /> : <FolderOpen className="size-3.5 shrink-0" />}
                    </>
                  ) : (
                    <FileIcon path={row.path} className="ml-[18px]" />
                  )}
                  <span className="min-w-0 flex-1 truncate">{row.name}</span>
                  {diff && <span className="text-[10px]">{diff.isNew ? 'U' : 'M'}</span>}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}

type TerminalLine = { input?: string; output: string[] };

function TerminalTab({ worktree, state }: PanelProps) {
  const [lines, setLines] = useState<TerminalLine[]>([]);
  const [input, setInput] = useState('');
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight;
  }, [lines]);
  const prompt = <><span className="text-sky-400">{worktree.branch}</span> <span className="text-emerald-400">❯</span></>;
  return (
    <div
      ref={boxRef}
      className="site-mono site-bare min-h-0 flex-1 overflow-y-auto bg-[#14181f] p-3 text-[12px] leading-[1.7] text-slate-200"
      onClick={(e) => e.currentTarget.querySelector('input')?.focus({ preventScroll: true })}
    >
      {lines.map((line, i) => (
        <div key={i}>
          <p>{prompt} {line.input}</p>
          {line.output.map((text, j) => (
            <p key={j} className={cn('whitespace-pre-wrap', text.startsWith('✓') ? 'text-emerald-300' : 'text-slate-400')}>{text}</p>
          ))}
        </div>
      ))}
      <form
        className="flex gap-[1ch]"
        onSubmit={(e) => {
          e.preventDefault();
          const output = runDemoCommand(input, worktree, state);
          setLines(output === 'clear' ? [] : [...lines, { input, output }]);
          setInput('');
        }}
      >
        <span className="shrink-0">{prompt}</span>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          aria-label="Terminal"
          placeholder="type help"
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent caret-emerald-300 outline-none placeholder:text-slate-600"
        />
      </form>
    </div>
  );
}

function Launcher({ worktree, dispatch }: PanelProps) {
  const card = 'flex h-20 cursor-pointer flex-col justify-between rounded-xl border border-border bg-foreground/[0.03] p-3.5 text-left text-sm transition-colors hover:bg-foreground/[0.08] [&>svg]:size-4';
  const open = (tab: PanelTab) => () => dispatch({ type: 'open-tab', tab });
  return (
    <div className="grid grid-cols-2 gap-3 p-5 pt-10">
      <button type="button" onClick={open(`file:${DEMO_FILES[worktree.project][0].path}`)} className={card}><Files />Files</button>
      <button type="button" onClick={open('terminal')} className={card}><SquareTerminal />Terminal</button>
      <button type="button" onClick={() => dispatch({ type: 'open-view', view: 'tasks' })} className={card}><ListTodo />Tasks</button>
      <button type="button" onClick={open('changes')} className={card}><FileDiff />Changes</button>
    </div>
  );
}

function tabLabel(tab: PanelTab, worktree: DemoWorktree): ReactNode {
  if (tab === 'changes') return <><FileDiff className="size-3.5 shrink-0" />Changes{worktree.diffs.length > 0 && <span>{worktree.diffs.length}</span>}</>;
  if (tab === 'terminal') return <><SquareTerminal className="size-3.5 shrink-0" />Terminal</>;
  const path = filePath(tab) ?? '';
  return <><FileIcon path={path} /><span className="truncate">{baseName(path)}</span></>;
}

export function SidePanel(props: PanelProps) {
  const { worktree, state, dispatch } = props;
  const { open, tabs, active } = state.panel;
  const path = active && filePath(active);
  return (
    <aside
      aria-hidden={!open}
      inert={!open}
      className={cn(
        'hidden shrink-0 overflow-hidden border-border bg-panel transition-[width] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] @3xl:block',
        open ? 'w-[400px] border-l @6xl:w-[460px]' : 'w-0',
      )}
    >
      <div className="flex h-full w-[400px] flex-col @6xl:w-[460px]">
        <div className="flex h-11 shrink-0 items-center gap-1 border-b border-border px-1.5">
          {tabs.map((tab) => (
            <span key={tab} className={cn('site-fade group/tab flex h-8 min-w-0 items-center rounded-lg transition-colors', tab === active ? 'bg-foreground/10' : 'text-foreground/75 hover:bg-foreground/[0.05]')}>
              <button type="button" aria-pressed={tab === active} onClick={() => dispatch({ type: 'open-tab', tab })} className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 pl-2.5">
                {tabLabel(tab, worktree)}
              </button>
              <button type="button" aria-label="Close tab" onClick={() => dispatch({ type: 'close-tab', tab })} className="mx-1 cursor-pointer rounded p-0.5 text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground">
                <X className="size-3" />
              </button>
            </span>
          ))}
          <button type="button" aria-label="Open a tab" onClick={() => dispatch({ type: 'new-tab' })} className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-foreground/10">
            <Plus className="size-4 text-foreground/75" />
          </button>
          <Maximize2 aria-hidden className={cn(ICON, 'ml-auto mr-1.5')} />
          <button type="button" aria-label="Hide side panel" onClick={() => dispatch({ type: 'toggle-panel' })} className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-foreground/10">
            <PanelRight className="size-4 text-foreground/75" />
          </button>
        </div>
        {active === null && <Launcher {...props} />}
        {active === 'changes' && <ChangesTab key={worktree.id} {...props} />}
        {active === 'terminal' && <TerminalTab key={worktree.id} {...props} />}
        {path && <FileTab key={worktree.project} {...props} path={path} />}
      </div>
    </aside>
  );
}
