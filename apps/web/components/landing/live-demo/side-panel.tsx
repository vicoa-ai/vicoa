'use client';

import { useEffect, useRef, useState, type Dispatch } from 'react';
import {
  ChevronDown, ChevronRight, ChevronsUpDown, Columns2, ExternalLink, FileDiff, Files, Folder, FolderOpen, FolderTree, GitBranch, List, ListFilter,
  ListTodo, Maximize2, Minus, PanelRight, Plus, RefreshCw, Search, SquareTerminal, X,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { DEMO_FILES, fileLines } from './demo-content';
import {
  baseName, filePath, isTerminal, PROJECTS,
  type DemoAction, type DemoDiff, type DemoPane, type DemoPanel, type DemoState, type DemoTask, type DemoWorktree, type DiffLine, type PanelTab, type TaskStatus,
} from './demo-state';
import { runDemoCommand, runningIn } from './demo-terminal';
import {
  CommentBox, countDiff, DiffCount, DiffLines, FileIcon, PriorityBars, PrincipalMark, ProjectIcon, StatusMark, TASK_STATUSES, TaskStatusIcon, taskStatus, useTyped,
} from './parts';

type PanelProps = { worktree: DemoWorktree; state: DemoState; dispatch: Dispatch<DemoAction> };

const ICON = 'size-3.5 shrink-0 text-foreground/75';

/** Lines of one file; pick one to comment on it and add it to the chat. */
function PickableLines({ path, lines, folded, state, dispatch, className }: Omit<PanelProps, 'worktree'> & {
  path: string;
  lines: DiffLine[];
  folded?: boolean;
  className?: string;
}) {
  const { selection, typing } = state;
  const picked = selection?.kind === 'line' && selection.path === path ? selection.line : null;
  const commentRef = useRef<HTMLDivElement>(null);
  // Not scrollIntoView, which would scroll the page as well.
  useEffect(() => {
    const comment = commentRef.current;
    const list = comment?.closest('.overflow-y-auto');
    if (picked === null || !comment || !list) return;
    const hidden = comment.getBoundingClientRect().bottom + 28 - list.getBoundingClientRect().bottom;
    if (hidden > 0) list.scrollBy({ top: hidden, behavior: 'smooth' });
  }, [picked]);
  const addToChat = (comment: string) => {
    if (picked === null || !lines[picked]) return;
    const number = lines.slice(0, picked + 1).filter((l) => l.kind !== 'del').length;
    dispatch({
      type: 'add-quote',
      quote: { text: lines[picked].text.trim(), source: `${baseName(path)}:${number}`, comment: comment.trim() || undefined },
    });
  };
  return (
    <DiffLines
      path={path}
      lines={lines}
      folded={folded}
      picked={picked}
      onPick={(line) => dispatch({ type: 'select', selection: picked === line ? null : { kind: 'line', path, line, byHand: true } })}
      below={
        <div ref={commentRef}>
          <CommentBox
            typing={typing?.field === 'comment' ? typing.text : undefined}
            focus={selection?.byHand}
            onDone={addToChat}
            className="sticky left-10 my-1.5 w-[min(20rem,calc(100cqw-3.25rem))]"
          />
        </div>
      }
      className={className}
    />
  );
}

function ChangedFile({ diff, open, worktree, state, dispatch, onToggle }: PanelProps & { diff: DemoDiff; open: boolean; onToggle: () => void }) {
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
          <PickableLines path={diff.path} lines={fileLines(worktree, diff.path)} folded state={state} dispatch={dispatch} />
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
export function treeRows(files: { path: string }[], folded: ReadonlySet<string> = new Set()): TreeRow[] {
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

function FileTab({ path, inDiff, worktree, state, dispatch }: PanelProps & { path: string; inDiff: boolean }) {
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set(['backend']));
  const known = DEMO_FILES[worktree.project];
  const files = [...known, ...worktree.diffs.filter((d) => !known.some((f) => f.path === d.path))];
  const change = (p: string) => worktree.diffs.find((d) => d.path === p);
  const touched = (folder: string) => worktree.diffs.some((d) => d.path.startsWith(`${folder}/`));
  const lines = fileLines(worktree, path);
  const shown = inDiff ? lines : lines.filter((l) => l.kind !== 'del').map(({ text }): DiffLine => ({ kind: 'same', text }));
  return (
    <>
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-3">
        <span className="min-w-0 flex-1 truncate text-foreground/70 [direction:rtl]">
          <bdi>{path.split('/').slice(0, -1).map((p) => `${p} › `)}<span className="text-foreground">{baseName(path)}</span></bdi>
        </span>
        <button
          type="button"
          aria-label="View changes"
          title={inDiff ? 'View file' : 'View changes'}
          aria-pressed={inDiff}
          data-tour="view-changes"
          onClick={() => dispatch({ type: 'toggle-diff', path })}
          className={cn('mx-1 flex size-6 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-foreground/10', inDiff && 'bg-foreground/12')}
        >
          <FileDiff className={ICON} />
        </button>
        <FolderTree aria-hidden className={ICON} />
      </div>
      <div className="flex min-h-0 flex-1">
        <PickableLines key={`${path}-${inDiff}`} path={path} lines={shown} state={state} dispatch={dispatch} className="site-fade min-w-0 flex-1" />
        <div className="site-bare w-[clamp(8.25rem,36cqw,10.5rem)] shrink-0 overflow-y-auto border-l border-border">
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

const OUTPUT: [RegExp, string][] = [
  [/^(✓|PASS|All \d+ tests)/, 'text-emerald-300'],
  [/^RERUN/, 'text-sky-300'],
  [/^▲/, 'text-slate-100'],
];

function Output({ text, delay }: { text: string; delay?: number }) {
  return (
    <p
      className={cn('whitespace-pre-wrap', OUTPUT.find(([start]) => start.test(text))?.[1] ?? 'text-slate-400', delay !== undefined && 'site-fade')}
      style={delay ? { animationDelay: `${delay}ms` } : undefined}
    >
      {text}
    </p>
  );
}

type TerminalLine = { input?: string; output: string[] };

function TerminalTab({ tab, worktree, state }: PanelProps & { tab: PanelTab }) {
  const [lines, setLines] = useState<TerminalLine[]>([]);
  const [input, setInput] = useState('');
  const boxRef = useRef<HTMLDivElement>(null);
  const running = runningIn(tab, worktree);
  const printed = running?.lines.length;
  useEffect(() => {
    if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight;
  }, [lines, printed]);
  const prompt = <><span className="text-sky-400">{worktree.branch}</span> <span className="text-emerald-400">❯</span></>;
  return (
    <div
      ref={boxRef}
      className="site-mono site-bare min-h-0 flex-1 overflow-y-auto bg-[#161c24] p-3 text-[12px] leading-[1.7] text-slate-200"
      onClick={(e) => e.currentTarget.querySelector('input')?.focus({ preventScroll: true })}
    >
      {running && (
        <>
          <p>{prompt} {running.command}</p>
          {running.lines.map((text, i) => <Output key={i} text={text} delay={i < running.start ? undefined : ((i - running.start) % 4) * 110} />)}
          {!running.over && <span aria-hidden className="mt-1 block h-[14px] w-[7px] bg-slate-300/80" />}
        </>
      )}
      {lines.map((line, i) => (
        <div key={i}>
          <p>{prompt} {line.input}</p>
          {line.output.map((text, j) => <Output key={j} text={text} />)}
        </div>
      ))}
      {(!running || running.over) && (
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
      )}
    </div>
  );
}

/** The tasks of the worktree's project. */
function TasksTab({ worktree, state, dispatch }: PanelProps) {
  const [folded, setFolded] = useState<ReadonlySet<TaskStatus>>(new Set());
  const tasks = state.tasks.filter((t) => t.project === worktree.project);
  const [first] = useState(() => new Map(tasks.map((t) => [t.id, t.status])));
  const agentOn = (task: DemoTask) => state.sessions.find((s) => s.id === task.sessionId);
  return (
    <>
      <div className="flex h-9 shrink-0 items-center gap-3 border-b border-border px-3.5">
        <span className="flex items-center gap-1.5"><ProjectIcon project={worktree.project} className="size-3.5" />{PROJECTS[worktree.project].name}</span>
        <span className="flex items-center gap-1.5 text-muted-foreground"><ListFilter className="size-3.5" />Filter</span>
        <span className="ml-auto flex items-center gap-1.5"><List className="size-3.5" />List</span>
        <button
          type="button"
          aria-label="Open the Tasks page"
          title="Open the Tasks page"
          onClick={() => dispatch({ type: 'open-view', view: 'tasks' })}
          className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
        >
          <ExternalLink className="size-3.5" />
        </button>
      </div>
      <div className="site-bare min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
        {TASK_STATUSES.map((status) => {
          const inStatus = tasks.filter((t) => t.status === status);
          if (inStatus.length === 0) return null;
          const closed = folded.has(status);
          return (
            <div key={status}>
              <button
                type="button"
                aria-expanded={!closed}
                onClick={() => {
                  const next = new Set(folded);
                  if (!next.delete(status)) next.add(status);
                  setFolded(next);
                }}
                className="flex h-9 w-full cursor-pointer items-center gap-2 rounded-lg bg-foreground/[0.05] px-3 text-left transition-colors hover:bg-foreground/[0.09]"
              >
                <ChevronRight className={cn('size-3 text-muted-foreground transition-transform', !closed && 'rotate-90')} />
                <TaskStatusIcon status={status} />
                <span className="font-medium">{taskStatus(status).label}</span>
                <span className="text-muted-foreground">{inStatus.length}</span>
              </button>
              {!closed && inStatus.map((task) => {
                const session = agentOn(task);
                return (
                  <button
                    key={`${task.id}-${task.status}`}
                    type="button"
                    onClick={() => dispatch({ type: 'open-task', id: task.id })}
                    className={cn(
                      'flex h-9 w-full cursor-pointer items-center gap-2 rounded-md pl-3 pr-8 text-left text-[13px] transition-colors hover:bg-foreground/[0.06]',
                      first.get(task.id) !== status && 'site-rise',
                    )}
                  >
                    <PriorityBars level={task.priority} />
                    <span className="shrink-0 text-[11px] text-muted-foreground">{task.id}</span>
                    <span className={cn('min-w-0 flex-1 truncate', status === 'done' && 'text-muted-foreground line-through')}>{task.title}</span>
                    {session && status !== 'done' && <StatusMark status={session.status} time="" />}
                    {task.assignee && <PrincipalMark who={task.assignee} />}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </>
  );
}

function Launcher({ worktree, dispatch, below }: PanelProps & { below: boolean }) {
  const card = 'flex h-20 cursor-pointer flex-col justify-between rounded-xl border border-border bg-foreground/[0.03] p-3.5 text-left text-sm transition-colors hover:bg-foreground/[0.08] [&>svg]:size-4';
  const open = (tab: PanelTab) => () => dispatch({ type: 'open-tab', tab, below });
  return (
    <div className="site-bare grid min-h-0 flex-1 grid-cols-2 content-start gap-3 overflow-y-auto p-5">
      <button type="button" onClick={open(`file:${DEMO_FILES[worktree.project][0].path}`)} className={card}><Files />Files</button>
      <button type="button" onClick={open('terminal')} className={card}><SquareTerminal />Terminal</button>
      <button type="button" onClick={open('tasks')} className={card}><ListTodo />Tasks</button>
      <button type="button" onClick={open('changes')} className={card}><FileDiff />Changes</button>
    </div>
  );
}

function TabLabel({ tab, worktree, panel }: { tab: PanelTab; worktree: DemoWorktree; panel: DemoPanel }) {
  const icon = 'size-3.5 shrink-0';
  if (tab === 'changes') return <><FileDiff className={icon} />Changes{worktree.diffs.length > 0 && <span>{worktree.diffs.length}</span>}</>;
  if (tab === 'tasks') return <><ListTodo className={icon} />Tasks</>;
  if (isTerminal(tab)) {
    const number = [...panel.tabs, ...(panel.below?.tabs ?? [])].filter(isTerminal).indexOf(tab) + 1;
    return <><SquareTerminal className={icon} /><span className="truncate">Terminal{number > 1 && ` ${number}`}</span></>;
  }
  const path = filePath(tab) ?? '';
  return <>{tab.startsWith('diff:') ? <FileDiff className={icon} /> : <FileIcon path={path} />}<span className="truncate">{baseName(path)}</span></>;
}

/** A row of tabs and what the active one shows. */
export function Pane({ pane: { tabs, active }, below = false, fixed = false, ...props }: PanelProps & {
  pane: DemoPane;
  below?: boolean;
  /** It has nowhere to hide. */
  fixed?: boolean;
}) {
  const { worktree, state, dispatch } = props;
  const path = active && filePath(active);
  return (
    <div className={cn('flex min-h-0 flex-1 flex-col', below && 'border-t border-border')}>
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-border px-1.5">
        {tabs.map((tab) => (
          <span key={tab} className={cn('site-fade group/tab flex h-8 min-w-0 items-center rounded-lg transition-colors', tab === active ? 'bg-foreground/10' : 'text-foreground/75 hover:bg-foreground/[0.05]')}>
            <button type="button" aria-pressed={tab === active} data-tour={`tab:${tab}`} onClick={() => dispatch({ type: 'open-tab', tab })} className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 pl-2.5 @max-sm:pr-2.5">
              <TabLabel tab={tab} worktree={worktree} panel={state.panel} />
            </button>
            <button type="button" aria-label="Close tab" onClick={() => dispatch({ type: 'close-tab', tab })} className="mx-1 cursor-pointer rounded p-0.5 text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground @max-sm:hidden">
              <X className="size-3" />
            </button>
          </span>
        ))}
        <button type="button" aria-label="Open a tab" onClick={() => dispatch({ type: 'new-tab', below })} className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-foreground/10">
          <Plus className="size-4 text-foreground/75" />
        </button>
        {!below && !fixed && (
          <>
            <Maximize2 aria-hidden className={cn(ICON, 'ml-auto mr-1.5')} />
            <button type="button" aria-label="Hide side panel" onClick={() => dispatch({ type: 'toggle-panel' })} className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-foreground/10">
              <PanelRight className="size-4 text-foreground/75" />
            </button>
          </>
        )}
      </div>
      {active === null && <Launcher {...props} below={below} />}
      {active === 'changes' && <ChangesTab key={worktree.id} {...props} />}
      {active === 'tasks' && <TasksTab key={worktree.project} {...props} />}
      {active && isTerminal(active) && <TerminalTab key={`${worktree.id}-${active}`} {...props} tab={active} />}
      {path && <FileTab key={worktree.project} {...props} path={path} inDiff={active.startsWith('diff:')} />}
    </div>
  );
}

export function SidePanel(props: PanelProps) {
  const { open, below, ...top } = props.state.panel;
  const wide = [top.active, below?.active].some((tab) => tab && filePath(tab));
  const width = wide ? 'w-[400px] @5xl:w-[440px] @6xl:w-[540px]' : 'w-[400px] @6xl:w-[460px]';
  return (
    <aside
      aria-hidden={!open}
      inert={!open}
      className={cn(
        'hidden shrink-0 overflow-hidden border-border bg-panel transition-[width] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] @3xl:block',
        open ? cn('border-l', width) : 'w-0',
      )}
    >
      <div className={cn('flex h-full flex-col', width)}>
        <Pane {...props} pane={top} />
        {below && <Pane {...props} pane={below} below />}
      </div>
    </aside>
  );
}
