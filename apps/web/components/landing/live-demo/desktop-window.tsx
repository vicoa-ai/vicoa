'use client';

import { useLayoutEffect, useRef, useState, type Dispatch, type MouseEvent, type ReactNode } from 'react';
import {
  ArrowUpRight, Check, ChevronDown, ChevronRight, Circle, CircleCheck, CirclePause, Clock, Columns3, Copy, Ellipsis, ExternalLink, Folder,
  FolderOpen, Folders, GitBranch, Kanban, Laptop, ListFilter, ListTodo, ListTree, MessageCirclePlus, MessageSquareQuote, Monitor, PanelLeft,
  PanelRight, Play, Plus, Search, Settings, Share, SlidersHorizontal, Zap,
} from 'lucide-react';
import { AutomationIcon } from '@/components/dashboard/automation-icon';
import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import { cn } from '@/lib/utils';
import { DEMO_MODELS } from './demo-content';
import {
  AGENT_NAMES, AGENTS, AUTOMATION_MACHINE, DEFAULT_MACHINE, PROJECT_IDS, PROJECTS, worktreeOf, writersOf,
  type AgentId, type DemoAction, type DemoSession, type DemoState, type DemoTask, type DemoWorktree, type ProjectId, type TaskStatus,
} from './demo-state';
import {
  AgentMark, CommentBox, Composer, countDiffs, DiffCount, Faces, LabelChip, PersonAvatar, prIcon, PrincipalMark, PriorityBars, PrMark, ProjectIcon, StatusMark,
  TASK_STATUSES, taskStatus, TaskStatusIcon, Transcript,
} from './parts';
import { isWide, SidePanel } from './side-panel';
import { TaskDetails } from './task-details';
import { usePanelGlide } from './use-panel-glide';

type SurfaceProps = { state: DemoState; dispatch: Dispatch<DemoAction> };

const ROW = 'flex w-full cursor-pointer items-center rounded-md text-left transition-colors hover:bg-foreground/[0.06]';
const ROW_SELECTED = 'bg-foreground/[0.08] dark:bg-foreground/10';
const ICON_BUTTON = 'flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground/75 transition-colors hover:bg-foreground/10 hover:text-foreground';
const CHIP = 'flex h-7 items-center gap-1.5 rounded-md border border-border bg-foreground/[0.03] px-2.5 text-xs';

function NavRow({ icon, label, selected, onClick }: { icon: ReactNode; label: string; selected?: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={cn(ROW, 'gap-3 px-3 py-1.5 [&>svg]:size-4', selected && ROW_SELECTED)}>
      {icon}
      {label}
    </button>
  );
}

function WorktreeGroup({ worktree, state, dispatch }: SurfaceProps & { worktree: DemoWorktree }) {
  const [closed, setClosed] = useState(false);
  const sessions = state.sessions.filter((s) => s.worktree === worktree.id);
  const waiting = sessions.find((s) => s.status === 'working') ?? sessions.find((s) => s.status !== 'idle');
  const added = worktree.id.startsWith('new-');
  return (
    <div className={added ? 'site-rise' : undefined}>
      <button
        type="button"
        aria-expanded={!closed}
        data-worktree={worktree.id}
        data-tour={`worktree:${worktree.id}`}
        onClick={() => setClosed(!closed)}
        onPointerEnter={() => worktree.pr && dispatch({ type: 'pr-card', worktree: worktree.id })}
        onPointerLeave={() => dispatch({ type: 'pr-card', worktree: null })}
        className={cn(ROW, 'min-h-7 gap-1.5 py-1 pl-3 pr-2 text-muted-foreground/70')}
      >
        <PrMark pr={worktree.pr} />
        <span className="truncate font-light">{worktree.branch}</span>
        <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground/50 transition-transform', !closed && 'rotate-90')} />
        {closed && (
          <span className="ml-auto flex items-center gap-2 text-[10px]">
            {waiting && <StatusMark status={waiting.status} time="" />}
            {sessions.length}
          </span>
        )}
      </button>
      <div className={cn('grid transition-[grid-template-rows] duration-300', closed ? 'grid-rows-[0fr]' : 'grid-rows-[1fr]')}>
        <div className="space-y-0.5 overflow-hidden pl-2">
          {sessions.map((session) => (
            <button
              key={session.id}
              type="button"
              data-tour={`session:${session.id}`}
              onClick={() => dispatch({ type: 'open-session', id: session.id })}
              className={cn(ROW, 'min-h-7 gap-1.5 py-1 pl-1.5 pr-2', state.view === 'chat' && state.activeId === session.id && ROW_SELECTED)}
            >
              <AgentMark agent={session.agent} size={12} />
              <span className="min-w-0 flex-1 truncate">{session.title}</span>
              {writersOf(session).length > 1 && <Faces people={writersOf(session)} className="size-3.5 text-[8px]" />}
              <StatusMark status={session.status} time={session.time} />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function UsageBar({ agent, label, used }: { agent: AgentId; label: string; used: number }) {
  return (
    <span className="flex flex-1 items-center gap-1.5">
      <AgentMark agent={agent} size={12} />
      <span className="text-muted-foreground/70">{label}</span>
      <span className="h-1 min-w-4 flex-1 overflow-hidden rounded-full bg-foreground/15">
        <span className="block h-full rounded-full bg-foreground/80" style={{ width: `${used}%` }} />
      </span>
      {used}%
    </span>
  );
}

function Sidebar({ state, dispatch }: SurfaceProps) {
  const [folded, setFolded] = useState<ProjectId | null>(null);
  return (
    <aside className="flex w-[248px] shrink-0 flex-col border-r border-border bg-surface-nav">
      <div className="flex h-11 shrink-0 items-center gap-2 px-4">
        <span className="size-3 rounded-full bg-[#ff5f57]" />
        <span className="size-3 rounded-full bg-[#febc2e]" />
        <span className="size-3 rounded-full bg-[#28c840]" />
        <span className="ml-3 text-sm">Vicoa</span>
        <PanelLeft aria-hidden className="size-4 text-muted-foreground" />
      </div>

      <div className="shrink-0 space-y-0.5 px-2 pb-2">
        <NavRow icon={<Plus />} label="New Session" selected={state.view === 'new'} onClick={() => dispatch({ type: 'open-view', view: 'new' })} />
        <NavRow icon={<ListTodo />} label="Tasks" selected={state.view === 'tasks'} onClick={() => dispatch({ type: 'open-view', view: 'tasks' })} />
        <NavRow icon={<AutomationIcon />} label="Automations" selected={state.view === 'automations'} onClick={() => dispatch({ type: 'open-view', view: 'automations' })} />
      </div>

      <div className="flex h-7 shrink-0 items-center gap-3 px-4 text-muted-foreground">
        <span className="flex-1 text-[0.8rem]">Workspaces</span>
        <Kanban aria-hidden className="size-3.5 opacity-70" />
        <ListFilter aria-hidden className="size-3.5 opacity-70" />
        <button type="button" aria-label="New session" onClick={() => dispatch({ type: 'open-view', view: 'new' })} className="cursor-pointer opacity-70 hover:opacity-100">
          <Plus className="size-3.5" />
        </button>
      </div>

      <div className="site-bare min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {PROJECT_IDS.map((project) => (
          <div key={project} className="mb-1.5">
            <button
              type="button"
              aria-expanded={folded !== project}
              onClick={() => setFolded(folded === project ? null : project)}
              className={cn(ROW, 'h-7 gap-1.5 px-2 text-[0.8rem]')}
            >
              <ProjectIcon project={project} />
              {PROJECTS[project].name}
              <ChevronDown className={cn('size-3 text-muted-foreground/60 transition-transform', folded === project && '-rotate-90')} />
            </button>
            {folded !== project && state.worktrees.filter((w) => w.project === project).map((worktree) => (
              <WorktreeGroup key={worktree.id} worktree={worktree} state={state} dispatch={dispatch} />
            ))}
          </div>
        ))}
      </div>

      <div className="shrink-0 space-y-2.5 px-3 pb-3 pt-2">
        <div className="flex gap-4 text-[11px]">
          <UsageBar agent="claude" label="wk" used={38} />
          <UsageBar agent="codex" label="5h" used={62} />
        </div>
        <div className="flex items-center gap-2">
          <PersonAvatar person="nick" className="size-6" />
          <span className="flex-1 truncate">nick@vicoa.ai</span>
          <Settings aria-hidden className="size-4 text-muted-foreground" />
        </div>
      </div>
    </aside>
  );
}

function PrCard({ state }: { state: DemoState }) {
  const ref = useRef<HTMLDivElement>(null);
  const worktree = state.worktrees.find((w) => w.id === state.prCard);
  const pr = worktree?.pr;
  const id = pr ? worktree.id : null;
  useLayoutEffect(() => {
    const card = ref.current;
    const root = card?.offsetParent;
    const row = root?.querySelector(`[data-worktree="${id}"]`);
    if (!card || !(root instanceof HTMLElement) || !row) return;
    const box = root.getBoundingClientRect();
    const scale = box.width / root.offsetWidth;
    card.style.top = `${(row.getBoundingClientRect().top - box.top) / scale - 8}px`;
  }, [id]);
  if (!pr) return null;
  const { label, className } = prIcon(pr);
  return (
    <div ref={ref} key={`${id}-${pr.state}`} className="site-pop pointer-events-none absolute left-[252px] z-30 w-72 origin-top-left rounded-lg border border-border bg-popover p-3 shadow-xl">
      <p className="flex items-center gap-1.5">
        <PrMark pr={pr} />
        <span className={cn('font-medium', className)}>{label}</span>
        #{pr.number}
        <span className="ml-auto flex items-center gap-1.5 text-[11px]"><span className="size-1.5 rounded-full bg-pr-open" />Checks passed</span>
      </p>
      <p className="mt-2.5">{pr.title}</p>
      <p className="mt-1.5 text-[11px] text-muted-foreground">{worktree.branch}</p>
      <div className="mt-3 grid grid-cols-2 gap-1.5 text-[11px]">
        <span className="flex items-center justify-center gap-1.5 rounded border border-border py-1"><ExternalLink className="size-3" />Open</span>
        <span className="flex items-center justify-center gap-1.5 rounded border border-border py-1"><Copy className="size-3" />Copy link</span>
      </div>
    </div>
  );
}

function Pick({ children, onClick }: { children: ReactNode; onClick?: () => void }) {
  const look = 'flex items-center gap-1.5 rounded-md px-2 py-1 text-foreground/85';
  if (!onClick) return <span className={look}>{children}</span>;
  return (
    <button type="button" onClick={onClick} className={cn(look, 'cursor-pointer transition-colors hover:bg-foreground/10')}>
      {children}
      <ChevronDown className="size-3 text-muted-foreground" />
    </button>
  );
}

function ComposerPicks({ agent, onAgent }: { agent: AgentId; onAgent?: () => void }) {
  const models: readonly string[] = DEMO_MODELS[agent];
  const [picked, setPicked] = useState({ agent, index: 0 });
  const [high, setHigh] = useState(true);
  const index = picked.agent === agent ? picked.index : 0;
  return (
    <span className="flex min-w-0 items-center gap-1 text-xs">
      <Plus aria-hidden className="mx-1 size-4" />
      {onAgent && <Pick onClick={onAgent}><AgentMark agent={agent} size={12} />{AGENT_NAMES[agent]}</Pick>}
      <Pick onClick={() => setPicked({ agent, index: (index + 1) % models.length })}>
        {!onAgent && <AgentMark agent={agent} size={12} />}
        {models[index]}
      </Pick>
      <Pick onClick={() => setHigh(!high)}>{high ? 'High' : 'Medium'}</Pick>
      <Pick><Zap className="size-3.5" />Auto mode</Pick>
    </span>
  );
}

type Spot = { x: number; y: number; text: string };

function SelectionMenu({ spot, commenting, onCopy, onQuote, onAsk }: {
  spot: Spot;
  commenting: ReactNode;
  onCopy: () => void;
  onQuote: () => void;
  onAsk: () => void;
}) {
  const row = 'flex w-full cursor-pointer items-center gap-2.5 rounded px-2.5 py-1.5 text-left transition-colors hover:bg-foreground/10 [&>svg]:size-4';
  if (commenting) return <div data-menu className="absolute z-20 w-72" style={{ left: Math.max(spot.x - 100, 12), top: spot.y }}>{commenting}</div>;
  return (
    <div
      data-menu
      className="site-pop absolute z-20 w-44 origin-top-left rounded-lg border border-menu-border bg-menu p-1 text-[13px] shadow-xl"
      style={{ left: spot.x, top: spot.y }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <button type="button" onClick={onCopy} className={row}><Copy />Copy</button>
      <button type="button" data-tour="add-to-chat" onClick={onQuote} className={row}><MessageSquareQuote />Add to chat</button>
      <button type="button" onClick={onAsk} className={row}><MessageCirclePlus />Ask in new chat</button>
    </div>
  );
}

function SessionSummary({ worktree }: { worktree: DemoWorktree }) {
  const project = PROJECTS[worktree.project];
  return (
    <div className="site-fade absolute right-3 top-2 z-10 hidden w-60 space-y-3 rounded-xl border border-border bg-card p-3.5 text-[13px] @[66rem]:block in-data-phone-first:hidden! [&>p]:flex [&>p]:items-center [&>p]:gap-2.5">
      <p><ProjectIcon project={worktree.project} />{project.name}</p>
      <p><FolderOpen className="size-4 text-muted-foreground" /><span className="truncate">~/{project.folder}/{worktree.branch}</span></p>
      <p><PrMark pr={worktree.pr} className="size-4" /><span className="flex-1 truncate">{worktree.branch}</span>{worktree.diffs.length > 0 && <DiffCount {...countDiffs(worktree.diffs)} />}</p>
      <p><Laptop className="size-4 text-muted-foreground" />{worktree.machine ?? DEFAULT_MACHINE}</p>
    </div>
  );
}

function ChatPane({ session, state, dispatch }: SurfaceProps & { session: DemoSession }) {
  const paneRef = useRef<HTMLDivElement>(null);
  const [spot, setSpot] = useState<Spot | null>(null);
  const worktree = worktreeOf(state, session);
  const selection = state.selection?.kind === 'reply' ? state.selection : null;
  const marked = selection?.text ?? null;
  const writers = writersOf(session);

  const place = (rect: DOMRect, text: string) => {
    const pane = paneRef.current;
    if (!pane?.offsetWidth) return;
    const box = pane.getBoundingClientRect();
    const scale = box.width / pane.offsetWidth;
    setSpot({
      x: Math.min((rect.right - box.left) / scale, pane.offsetWidth - 190),
      y: Math.min((rect.bottom - box.top) / scale + 4, pane.offsetHeight - 120),
      text,
    });
  };

  useLayoutEffect(() => {
    if (!marked) return;
    const rect = paneRef.current?.querySelector(`[data-tour="say:${CSS.escape(marked)}"]`)?.getBoundingClientRect();
    if (rect) place(rect, marked);
    return () => setSpot((now) => (now?.text === marked ? null : now));
  }, [marked]);

  const readSelection = (e: MouseEvent<HTMLElement>) => {
    if (e.target instanceof Element && e.target.closest('[data-menu]')) return;
    if (state.selection) dispatch({ type: 'select', selection: null });
    const picked = window.getSelection();
    const text = picked?.toString().trim() ?? '';
    if (!picked || text.length < 3 || !paneRef.current?.contains(picked.anchorNode)) return setSpot(null);
    const rects = picked.getRangeAt(0).getClientRects();
    if (rects.length > 0) place(rects[rects.length - 1], text);
  };
  const clearSelectionOnButtonPress = (e: MouseEvent<HTMLElement>) => {
    if (!(e.target instanceof Element) || e.target.closest('[data-menu]') || !e.target.closest('button')) return;
    setSpot(null);
    window.getSelection()?.removeAllRanges();
  };
  const finish = () => {
    setSpot(null);
    window.getSelection()?.removeAllRanges();
    dispatch({ type: 'select', selection: null });
  };

  return (
    <section data-glide-clip className="flex min-w-0 flex-1 flex-col bg-surface-canvas">
      <header className="flex h-11 shrink-0 items-center gap-1 pl-5 pr-3">
        <AgentMark agent={session.agent} size={14} />
        <span className="ml-1 truncate text-sm">{session.title}</span>
        <Plus aria-hidden className="ml-4 size-4 shrink-0 text-foreground/75" />
        <span data-glide="edge" className="ml-auto flex items-center">
          {writers.length > 1 && <span className="mr-1.5"><Faces people={writers} className="size-5 text-[10px]" /></span>}
          <Ellipsis aria-hidden className="mx-1.5 size-4 text-foreground/75" />
          <Share aria-hidden className="mx-1.5 size-4 text-foreground/75" />
          <ListTree aria-hidden className="mx-1.5 size-4 text-foreground/75" />
          {!state.panel.open && (
            <button type="button" aria-label="Show side panel" onClick={() => dispatch({ type: 'toggle-panel' })} className={ICON_BUTTON}>
              <PanelRight className="size-4" />
            </button>
          )}
        </span>
      </header>
      <div ref={paneRef} data-glide="middle" onMouseUp={readSelection} onClick={clearSelectionOnButtonPress} className="@container relative flex min-h-0 flex-1 flex-col">
        {!state.panel.open && <SessionSummary worktree={worktree} />}
        <Transcript
          session={session}
          marked={marked}
          onAnswer={(option) => dispatch({ type: 'answer', id: session.id, option })}
          onOpenFile={(path, changed) =>
            dispatch({ type: 'open-tab', tab: changed && worktree.diffs.some((d) => d.path === path) ? `diff:${path}` : `file:${path}` })
          }
          className="px-[max(1.75rem,calc(50%-17rem))] py-4 text-sm leading-relaxed"
        />
        {spot && (
          <SelectionMenu
            spot={spot}
            commenting={
              selection?.awaitingComment && (
                <CommentBox
                  typing={state.typing?.field === 'comment' ? state.typing.text : undefined}
                  focus={selection.byHand}
                  onDone={(comment) => dispatch({ type: 'comment-quote', comment })}
                />
              )
            }
            onCopy={() => {
              void navigator.clipboard?.writeText(spot.text).catch(() => undefined);
              finish();
            }}
            onQuote={() => dispatch({ type: 'add-quote', quote: { text: spot.text }, askComment: true, byHand: true })}
            onAsk={() => {
              finish();
              dispatch({ type: 'open-view', view: 'new' });
              dispatch({ type: 'add-quote', quote: { text: spot.text } });
            }}
          />
        )}
      </div>
      <div data-glide="middle">
        <Composer
          label={`Message ${AGENT_NAMES[session.agent]}`}
          placeholder="Type messages, @files, #sessions or tasks, /skills or commands"
          onSend={(text) => dispatch({ type: 'send', id: session.id, text })}
          typing={state.typing?.field === 'message' ? state.typing.text : undefined}
          quotes={state.quotes}
          onRemoveQuote={(index) => dispatch({ type: 'remove-quote', index })}
          tour="send"
          className="mx-[max(1rem,calc(50%-18.5rem))] mb-4 rounded-[1.6rem] px-5 pb-3 pt-4 text-sm"
          controls={<ComposerPicks agent={session.agent} />}
        />
      </div>
    </section>
  );
}

function PageHeader({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <header className="flex h-11 shrink-0 items-center gap-2 overflow-hidden border-b border-border px-4">
      <span className="flex items-center gap-2 pr-1 text-sm font-medium [&>svg]:size-4">{icon}{title}</span>
      {children}
    </header>
  );
}

function TaskCard({ task, session, dispatch }: { task: DemoTask; session?: DemoSession; dispatch: Dispatch<DemoAction> }) {
  const [picking, setPicking] = useState(false);
  const done = task.status === 'done';
  return (
    <div className="group/card relative rounded-lg border border-border bg-card px-2.5 py-3 shadow-xs dark:bg-[color-mix(in_srgb,var(--color-secondary),var(--color-background)_22%)] transition-colors hover:bg-accent/30 dark:hover:bg-secondary">
      <div className="flex h-4 items-center gap-1.5 text-[11px] text-muted-foreground">
        <PriorityBars level={task.priority} />
        {task.id}
        {task.sessionId === null && !done && (
          <button
            type="button"
            aria-label={`Start a session on ${task.id}`}
            title="Start session"
            aria-expanded={picking}
            onClick={() => setPicking(!picking)}
            className="relative z-10 ml-auto flex size-5 cursor-pointer items-center justify-center rounded-md text-foreground/70 transition-colors hover:bg-foreground/10 hover:text-foreground"
          >
            <Play className="size-3" />
          </button>
        )}
        {session && (
          <button
            type="button"
            aria-label={`Open the session for ${task.id}`}
            onClick={() => dispatch({ type: 'open-session', id: session.id })}
            className="site-pop relative z-10 ml-auto flex cursor-pointer items-center gap-1.5 rounded-full bg-foreground/[0.07] px-1.5 py-0.5 transition-colors hover:bg-foreground/15"
          >
            <AgentMark agent={session.agent} size={11} />
            <StatusMark status={session.status} time={session.time} />
          </button>
        )}
      </div>
      <button
        type="button"
        data-tour={`card:${task.id}`}
        onClick={() => dispatch({ type: 'open-task', id: task.id })}
        className={cn('mt-1.5 block cursor-pointer text-left text-sm font-medium leading-snug after:absolute after:inset-0', done && 'text-muted-foreground')}
      >
        {task.title}
      </button>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className="mr-1 flex items-center gap-1.5"><ProjectIcon project={task.project} className="size-3.5" />{PROJECTS[task.project].name}</span>
        {task.labels.map((label) => <LabelChip key={label} label={label} />)}
        {task.assignee && <span className="ml-auto"><PrincipalMark who={task.assignee} /></span>}
      </div>
      {picking && task.sessionId === null && (
        <div className="site-rise relative z-10 mt-2.5 grid grid-cols-2 gap-1 border-t border-border pt-2.5 text-[11px]">
          {AGENTS.map((agent) => (
            <button
              key={agent}
              type="button"
              onClick={() => dispatch({ type: 'assign', id: task.id, to: agent })}
              className="flex cursor-pointer items-center gap-1.5 rounded-md bg-foreground/[0.05] px-2 py-1 transition-colors hover:bg-foreground/10"
            >
              <AgentMark agent={agent} size={11} />
              <span className="truncate">{AGENT_NAMES[agent]}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function NewTask({ onAdd }: { onAdd: (title: string) => void }) {
  return (
    <input
      autoFocus
      aria-label="Task title"
      placeholder="Task title"
      onBlur={(e) => onAdd(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') e.currentTarget.value = '';
        if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
      }}
      className="site-rise w-full rounded-lg border border-sky-500/60 bg-card dark:bg-[color-mix(in_srgb,var(--color-secondary),var(--color-background)_22%)] px-2.5 py-2.5 text-sm outline-none placeholder:text-muted-foreground/60"
    />
  );
}

function TasksPane({ state, dispatch }: SurfaceProps) {
  const [project, setProject] = useState<ProjectId | null>(null);
  const [adding, setAdding] = useState<TaskStatus | null>(null);
  const nextProject = () => setProject(project === null ? 'vicoa' : project === 'vicoa' ? 'habit-rewards' : null);
  return (
    <section className="flex min-w-0 flex-1 flex-col bg-surface-canvas">
      <PageHeader icon={<ListTodo />} title="Tasks">
        <Settings aria-hidden className="size-3.5 text-foreground/75" />
        <span className="ml-3 flex h-7 items-center gap-3 rounded-md bg-foreground/[0.08] px-2.5">All tasks<Ellipsis className="size-3.5" /></span>
        <Plus aria-hidden className="mx-1.5 size-3.5 shrink-0" />
        <button type="button" onClick={nextProject} className={cn(CHIP, 'shrink-0 cursor-pointer transition-colors hover:bg-foreground/10')}>
          {project ? <ProjectIcon project={project} className="size-3.5" /> : <Folders className="size-3.5" />}
          {project ? PROJECTS[project].name : 'All projects'}
        </button>
        <span className={CHIP}><ListFilter className="size-3.5" />Filter</span>
        <span className="ml-auto flex shrink-0 items-center gap-2">
          <span className={cn(CHIP, 'hidden @4xl:flex')}><Columns3 className="size-3.5" />Board</span>
          <span className={cn(CHIP, 'hidden @4xl:flex')}><SlidersHorizontal className="size-3.5" />Display</span>
          <button type="button" onClick={() => setAdding('todo')} className="flex h-7 cursor-pointer items-center gap-1 rounded-md bg-primary px-2.5 font-medium text-primary-foreground transition-opacity hover:opacity-85">
            <Plus className="size-3.5" />
            New task
          </button>
        </span>
      </PageHeader>
      <div className="site-bare flex min-h-0 flex-1 gap-3 overflow-x-auto p-3">
        {TASK_STATUSES.map((status) => {
          const tasks = state.tasks.filter((t) => t.status === status && (project === null || t.project === project));
          return (
            <div key={status} className={cn('flex w-[252px] shrink-0 flex-col rounded-xl p-2.5', taskStatus(status).column)}>
              <p className="flex items-center gap-1.5 px-1 pb-2.5 pt-0.5 font-medium">
                <TaskStatusIcon status={status} />
                {taskStatus(status).label}
                <span className="font-normal text-muted-foreground">{tasks.length}</span>
                <button type="button" aria-label={`Add a task to ${taskStatus(status).label}`} onClick={() => setAdding(status)} className="ml-auto cursor-pointer rounded p-0.5 text-foreground/75 transition-colors hover:bg-foreground/10">
                  <Plus className="size-3.5" />
                </button>
              </p>
              <div className="site-bare min-h-0 flex-1 space-y-2 overflow-y-auto">
                {adding === status && (
                  <NewTask
                    onAdd={(title) => {
                      setAdding(null);
                      dispatch({ type: 'add-task', title, status });
                    }}
                  />
                )}
                {tasks.map((task) => (
                  <div key={`${task.id}-${task.status}`} className={task.sessionId?.startsWith('new-') ? 'site-rise' : undefined}>
                    <TaskCard task={task} session={state.sessions.find((s) => s.id === task.sessionId)} dispatch={dispatch} />
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Field({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex h-9 items-center justify-between gap-3 border-b border-border/60 px-3 last:border-b-0">
      {name}
      <span className="flex items-center gap-1.5">{children}</span>
    </div>
  );
}

const FIELDS = 'mt-2 rounded-lg border border-border bg-foreground/[0.02]';

function AutomationsPane({ state, dispatch }: SurfaceProps) {
  const open = state.automations.find((a) => a.id === state.automationId) ?? state.automations[0];
  const running = open.runs.some((r) => r.running);
  return (
    <section className="flex min-w-0 flex-1 bg-surface-canvas">
      <div className="flex w-[300px] shrink-0 flex-col border-r border-border">
        <PageHeader icon={<AutomationIcon />} title="Automations">
          <span className="ml-auto flex size-7 items-center justify-center rounded-md border border-border"><ListFilter aria-hidden className="size-3.5" /></span>
          <span className="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground"><Plus aria-hidden className="size-3.5" /></span>
        </PageHeader>
        <p className="flex h-11 shrink-0 items-center gap-2.5 border-b border-border px-4 text-[13px] text-muted-foreground/60"><Search className="size-3.5" />Search automations</p>
        {PROJECT_IDS.map((project) => (
          <div key={project}>
            <p className="flex items-center gap-2 px-4 pb-1 pt-3.5"><ProjectIcon project={project} className="size-3.5" />{PROJECTS[project].name}</p>
            {state.automations.filter((a) => a.project === project).map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => dispatch({ type: 'open-automation', id: a.id })}
                className={cn('flex w-full cursor-pointer items-center gap-3 border-b border-border/60 px-4 py-2.5 text-left transition-colors hover:bg-foreground/[0.04]', a.id === open.id && 'bg-foreground/[0.08]')}
              >
                {a.runs.some((r) => r.running) ? <WorkingSpinner size={15} /> : a.enabled ? <Circle className="size-4 text-muted-foreground" /> : <CirclePause className="size-4 text-muted-foreground" />}
                <span className={cn('min-w-0 flex-1', !a.enabled && 'opacity-60')}>
                  <span className="block truncate text-[13px]">{a.title}</span>
                  <span className="block truncate text-[11px] text-muted-foreground">{a.enabled ? a.schedule : 'Paused'}</span>
                </span>
              </button>
            ))}
          </div>
        ))}
      </div>
      <div key={open.id} className="site-bare site-fade min-w-0 flex-1 overflow-y-auto">
        <div className="flex h-11 items-center gap-2 border-b border-border px-5">
          {open.enabled ? 'Active' : 'Paused'}
          <button type="button" onClick={() => dispatch({ type: 'toggle-automation', id: open.id })} className={cn(CHIP, 'ml-auto cursor-pointer transition-colors hover:bg-foreground/10')}>
            {open.enabled ? 'Pause' : 'Resume'}
          </button>
          <button
            type="button"
            data-tour="run"
            disabled={running}
            onClick={() => dispatch({ type: 'run-automation', id: open.id })}
            className="flex h-7 cursor-pointer items-center gap-1.5 rounded-md bg-primary px-2.5 font-medium text-primary-foreground transition-opacity disabled:cursor-default disabled:opacity-50"
          >
            {running ? <WorkingSpinner size={12} /> : <Play className="size-3" />}
            {running ? 'Running' : 'Run now'}
          </button>
        </div>
        <div className="mx-auto max-w-2xl px-5 py-5 text-[13px]">
          <h3 className="text-lg font-medium">{open.title}</h3>
          <p className={cn(FIELDS, 'mt-3 px-3 py-3 leading-relaxed')}>{open.prompt}</p>
          <p className="mt-5 text-muted-foreground">Details</p>
          <div className={FIELDS}>
            <Field name="Runs in">New session each run</Field>
            <Field name="Runs on">{AUTOMATION_MACHINE}<span className="size-1.5 rounded-full bg-success" /></Field>
            <Field name="Project"><Folder className="size-3.5" />{PROJECTS[open.project].folder}<GitBranch className="ml-3 size-3.5" />New worktree</Field>
            <Field name="Agent"><AgentMark agent={open.agent} size={13} />{AGENT_NAMES[open.agent]}</Field>
            <Field name="Repeat"><Clock className="size-3.5" />{open.schedule}</Field>
          </div>
          <p className="mt-5 text-muted-foreground">Run history</p>
          <div className={FIELDS}>
            {open.runs.map((run) => {
              const opens = run.id.startsWith('new-');
              return (
                <button
                  key={run.id}
                  type="button"
                  disabled={!opens}
                  onClick={() => dispatch({ type: 'open-session', id: run.id })}
                  className={cn('flex h-9 w-full items-center gap-2 border-b border-border/60 px-3 text-left last:border-b-0', opens && 'site-rise cursor-pointer hover:bg-foreground/[0.04]')}
                >
                  {run.running ? <WorkingSpinner size={14} /> : <CircleCheck className="size-4 text-success" />}
                  {open.title}
                  <span className="ml-auto text-xs text-muted-foreground">{run.when}</span>
                  {opens && <ArrowUpRight className="size-3.5" />}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}

function NewSessionPane({ state, dispatch }: SurfaceProps) {
  const [agent, setAgent] = useState<AgentId>('claude');
  const [project, setProject] = useState<ProjectId>('vicoa');
  const [split, setSplit] = useState(true);
  const chip = 'flex h-8 items-center gap-2 rounded-lg bg-composer px-3';
  const switchProject = () => setProject(project === 'vicoa' ? 'habit-rewards' : 'vicoa');
  return (
    <section className="flex min-w-0 flex-1 flex-col bg-surface-canvas">
      <header className="flex h-11 shrink-0 items-center px-5 text-sm">New Session</header>
      <div className="flex flex-1 flex-col items-center justify-center pb-8">
        <ProjectIcon project={project} className="size-12 rounded-xl" />
        <h3 className="mt-6 text-2xl font-normal tracking-normal">
          What should we build in{' '}
          <button type="button" onClick={switchProject} className="cursor-pointer border-b-2 border-dotted border-foreground/50 transition-colors hover:border-foreground">
            {PROJECTS[project].folder}
          </button>
          ?
        </h3>
      </div>
      <div className="mx-auto w-full max-w-[54rem] px-4 pb-4">
        <div className="mb-2 flex gap-1.5">
          <span className={chip}><Monitor className="size-3.5" />{DEFAULT_MACHINE}<span className="size-1.5 rounded-full bg-success" /></span>
          <button type="button" onClick={switchProject} className={cn(chip, 'cursor-pointer hover:brightness-110')}><Folder className="size-3.5" />{PROJECTS[project].folder}</button>
          <button type="button" aria-pressed={split} onClick={() => setSplit(!split)} className={cn(chip, 'cursor-pointer hover:brightness-110')}>
            <GitBranch className="size-3.5" />
            {split ? 'New worktree' : 'main'}
            {split && <Check className="size-3" />}
          </button>
          <span className={cn(chip, 'text-muted-foreground')}><ListTodo className="size-3.5" />Choose task</span>
        </div>
        <Composer
          label="First message"
          placeholder="Type messages, @files, #sessions or tasks, /skills or commands"
          onSend={(text) => dispatch({ type: 'start-session', agent, project, prompt: text.trim() || (state.quotes[0]?.text ?? '') })}
          quotes={state.quotes}
          onRemoveQuote={(index) => dispatch({ type: 'remove-quote', index })}
          className="rounded-[1.6rem] px-5 pb-3 pt-4 text-sm"
          controls={<ComposerPicks agent={agent} onAgent={() => setAgent(AGENTS[(AGENTS.indexOf(agent) + 1) % AGENTS.length])} />}
        />
      </div>
    </section>
  );
}

/** Laid out at the app's own sizes, then drawn at `--fit` of them. */
export function DesktopWindow({ state, dispatch, inert, className }: SurfaceProps & { inert?: boolean; className?: string }) {
  const session = state.sessions.find((s) => s.id === state.activeId) ?? state.sessions[0];
  const task = state.tasks.find((t) => t.id === state.taskId);
  const ref = useRef<HTMLDivElement>(null);
  usePanelGlide(ref, `${state.view} ${state.panel.open} ${isWide(state.panel)}`);
  return (
    <div
      ref={ref}
      inert={inert}
      role="region"
      aria-label="Interactive demo of the Vicoa desktop app"
      className={cn('relative overflow-hidden rounded-xl border border-black/20 max-md:rounded-md bg-surface-canvas shadow-[0_40px_90px_-30px_rgb(3_8_30/0.75)] [--fit:0.28] sm:[--fit:0.5] md:[--fit:0.78] xl:[--fit:0.86] dark:border-white/15', className)}
    >
      <div className="site-app @container absolute left-0 top-0 flex h-[calc(100%/var(--fit))] w-[calc(100%/var(--fit))] origin-top-left scale-(--fit) text-left text-xs text-foreground">
        <Sidebar state={state} dispatch={dispatch} />
        <PrCard state={state} />
        {state.view === 'chat' && (
          <>
            <ChatPane key={session.id} session={session} state={state} dispatch={dispatch} />
            <SidePanel worktree={worktreeOf(state, session)} state={state} dispatch={dispatch} />
          </>
        )}
        {state.view === 'tasks' && !task && <TasksPane state={state} dispatch={dispatch} />}
        {state.view === 'tasks' && task && <TaskDetails key={task.id} task={task} state={state} dispatch={dispatch} />}
        {state.view === 'automations' && <AutomationsPane state={state} dispatch={dispatch} />}
        {state.view === 'new' && <NewSessionPane state={state} dispatch={dispatch} />}
      </div>
    </div>
  );
}
