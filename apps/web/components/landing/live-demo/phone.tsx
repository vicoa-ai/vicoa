'use client';

import { useState, type Dispatch, type ReactNode } from 'react';
import Image from 'next/image';
import {
  Camera, ChevronDown, ChevronLeft, ChevronRight, ChevronsDownUp, Circle, CirclePause, Clock, Ellipsis, Flashlight, Folder, FolderOpen, GitBranch, ListFilter,
  ListTodo, Lock, MessageCircle, Mic, Play, Plus, RefreshCw, Search, Settings, User, X,
} from 'lucide-react';
import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import { UsageRing } from '@/components/usage/usage-ring';
import { cn } from '@/lib/utils';
import { DEMO_FILES, fileLines } from './demo-content';
import {
  AGENT_NAMES, agoLabel, baseName, filePath, noticeText, PROJECT_IDS, PROJECTS, worktreeOf,
  type DemoAction, type DemoSession, type DemoState, type DemoWorktree, type PhoneScreen, type TaskStatus,
} from './demo-state';
import { AgentMark, Code, Composer, countDiff, DiffCount, DiffLines, EDITOR, FileIcon, LabelChip, PriorityBars, ProjectIcon, StatusMark, TASK_STATUSES, TaskStatusIcon, Transcript, taskStatus } from './parts';
import { PreviewScreen } from './preview-screen';
import { treeRows } from './side-panel';

type SurfaceProps = { state: DemoState; dispatch: Dispatch<DemoAction> };

const CARD = 'border border-black/[0.06] bg-white dark:border-white/[0.07] dark:bg-[#222b35]';
const TAP = 'cursor-pointer transition-colors active:bg-foreground/10';
const LIST = 'site-bare min-h-0 flex-1 overflow-y-auto px-4 pb-28';

function StatusBar({ time }: { time: string | null }) {
  return (
    <div aria-hidden className="flex h-[54px] shrink-0 items-center justify-between px-9 pt-3 text-[16px] font-semibold">
      <span>{time}</span>
      <span className="flex items-center gap-1.5">
        <svg viewBox="0 0 17 11" className="h-3 fill-current"><rect y="7" width="3" height="4" rx="0.8" /><rect x="4.6" y="4.7" width="3" height="6.3" rx="0.8" /><rect x="9.2" y="2.4" width="3" height="8.6" rx="0.8" /><rect x="13.8" width="3" height="11" rx="0.8" /></svg>
        <svg viewBox="0 0 16 11" className="h-3 fill-none stroke-current" strokeWidth="1.9" strokeLinecap="round"><path d="M1.2 4a9.6 9.6 0 0 1 13.6 0M3.7 6.6a6 6 0 0 1 8.6 0" /><circle cx="8" cy="9.3" r="0.7" fill="currentColor" /></svg>
        <span className="flex h-[13px] w-[25px] items-center rounded-[4px] border border-current/50 p-[1.5px]"><span className="h-full w-3/4 rounded-[2px] bg-current" /></span>
      </span>
    </div>
  );
}

function ScreenHeader({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex h-16 shrink-0 items-center gap-5 px-6 [&>svg]:size-[22px]">
      <span className="flex-1 text-[25px] font-medium tracking-tight">{title}</span>
      {children}
    </div>
  );
}

function SessionsScreen({ state, dispatch }: SurfaceProps) {
  return (
    <>
      <ScreenHeader title="Vicoa"><Search aria-hidden /><ListFilter aria-hidden /><User aria-hidden /><Plus aria-hidden /></ScreenHeader>
      <div className={LIST}>
        {PROJECT_IDS.map((project) => (
          <div key={project}>
            <p className="flex items-center gap-2 px-1.5 pb-2 pt-3 text-[15px]">
              <ProjectIcon project={project} className="size-[18px]" />
              {PROJECTS[project].name}
              <ChevronDown className="size-4 text-muted-foreground" />
            </p>
            <div className="space-y-2.5">
              {state.sessions.filter((s) => worktreeOf(state, s).project === project).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  data-tour={`session:${s.id}`}
                  onClick={() => dispatch({ type: 'open-session', id: s.id })}
                  className={cn('flex w-full items-center gap-3 rounded-[22px] px-3.5 py-3 text-left', CARD, TAP, s.id.startsWith('new-') && 'site-rise')}
                >
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-foreground/[0.06]"><AgentMark agent={s.agent} size={18} /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px]">{s.title}</span>
                    <span className="mt-0.5 flex items-center justify-between gap-2 text-[12.5px] text-muted-foreground">
                      <span className="truncate">{worktreeOf(state, s).branch}</span>
                      <StatusMark status={s.status} time={s.time} />
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

const ROUND = 'flex size-9 shrink-0 items-center justify-center rounded-full';

function ChatScreen({ session, state, dispatch }: SurfaceProps & { session: DemoSession }) {
  const worktree = worktreeOf(state, session);
  return (
    <>
      <div className="flex h-14 shrink-0 items-center gap-1 px-3">
        <button type="button" aria-label="Back to sessions" data-tour="back" onClick={() => dispatch({ type: 'open-phone', screen: 'sessions' })} className={cn(ROUND, TAP)}>
          <ChevronLeft className="size-6" />
        </button>
        <span className="min-w-0 flex-1 text-center">
          <span className="block truncate text-[16px] font-medium">{session.title}</span>
          <span className="block truncate text-[12px] text-muted-foreground">~/{PROJECTS[worktree.project].folder}/{worktree.branch}</span>
        </span>
        <span className={ROUND}><Ellipsis aria-hidden className="size-5" /></span>
      </div>
      <Transcript
        session={session}
        look="phone"
        marked={state.selection?.kind === 'reply' ? state.selection.text : null}
        onAnswer={(option) => dispatch({ type: 'answer', id: session.id, option })}
        onOpenFile={(path) => {
          if (path.startsWith('https://')) return dispatch({ type: 'open-phone', screen: 'preview' });
          dispatch({ type: 'open-tab', tab: `file:${path}` });
          dispatch({ type: 'open-phone', screen: 'files' });
        }}
        className="px-5 py-3 text-[15.5px] leading-[1.5]"
      />
      <Composer
        label={`Message ${AGENT_NAMES[session.agent]} from the phone`}
        placeholder="Type messages, @files, /skills"
        onSend={(text) => dispatch({ type: 'send', id: session.id, text })}
        typing={state.typing?.field === 'message' ? state.typing.text : undefined}
        quotes={state.view === 'chat' ? state.quotes : undefined}
        onRemoveQuote={(index) => dispatch({ type: 'remove-quote', index })}
        tour="send"
        className="mx-3 mb-8 rounded-[26px] border-black/[0.08] px-4 pb-2.5 pt-3.5 text-[15.5px] dark:border-white/10 dark:bg-[#1f2730]"
        controls={
          <span className="flex flex-1 items-center gap-0.5">
            <Plus aria-hidden className="mr-2 size-5" />
            <Settings aria-hidden className="mr-1 size-5" />
            <button type="button" aria-label="Files and changes" data-tour="changes" onClick={() => dispatch({ type: 'open-phone', screen: 'changes' })} className={cn(ROUND, TAP)}>
              <Folder className="size-5" />
            </button>
            <UsageRing pct={38} size={18} />
            <Mic aria-hidden className="ml-auto mr-2 size-5" />
          </span>
        }
      />
    </>
  );
}

function PhoneFiles({ worktree, state, dispatch }: SurfaceProps & { worktree: DemoWorktree }) {
  const files = DEMO_FILES[worktree.project];
  const open = files.find((f) => state.panel.active !== null && f.path === filePath(state.panel.active));
  if (open) {
    return (
      <div key={open.path} className="site-fade flex min-h-0 flex-1 flex-col">
        <button type="button" onClick={() => dispatch({ type: 'close-tab', tab: `file:${open.path}` })} className={cn('flex h-10 shrink-0 items-center gap-2 px-4 text-[15px]', TAP)}>
          <ChevronLeft className="size-5" />
          <FileIcon path={open.path} className="size-4" />
          {baseName(open.path)}
        </button>
        <pre className={cn('site-bare min-h-0 flex-1 overflow-auto px-4 py-3 !text-[13px]', EDITOR, 'dark:bg-[#282c34]')}><Code code={fileLines(worktree, open.path).filter((l) => l.kind !== 'del').map((l) => l.text).join('\n')} /></pre>
      </div>
    );
  }
  return (
    <div className={LIST}>
      {treeRows(files).map((row) => {
        const Row = row.folder ? 'p' : 'button';
        return (
          <Row
            key={row.path}
            {...(!row.folder && { type: 'button', onClick: () => dispatch({ type: 'open-tab', tab: `file:${row.path}` }) })}
            style={{ paddingLeft: 4 + row.depth * 16 }}
            className={cn('flex h-10 w-full items-center gap-2.5 text-left text-[15px]', !row.folder && TAP)}
          >
            {row.folder ? <><ChevronDown className="size-4 text-muted-foreground" /><FolderOpen className="size-[18px] text-muted-foreground" /></> : <FileIcon path={row.path} className="ml-[26px] size-[18px]" />}
            {row.name}
          </Row>
        );
      })}
    </div>
  );
}

function PhoneChanges({ worktree }: { worktree: DemoWorktree }) {
  const [open, setOpen] = useState<string | null>(worktree.diffs[0]?.path ?? null);
  return (
    <>
      <div className="flex h-11 shrink-0 items-center gap-4 px-5 text-[13.5px] [&>svg]:size-4">
        <GitBranch className="-mr-2" />
        <span className="min-w-0 flex-1 truncate">{worktree.branch}</span>
        <RefreshCw aria-hidden />
        <ChevronsDownUp aria-hidden />
      </div>
      <div className="site-bare min-h-0 flex-1 overflow-y-auto pb-10">
        <p className="px-5 py-2.5 text-[13.5px]">{worktree.diffs.length === 0 ? 'Nothing left to commit' : `Changed · ${worktree.diffs.length}`}</p>
        {worktree.diffs.map((diff) => (
          <div key={diff.path} className="site-rise">
            <button type="button" aria-expanded={open === diff.path} onClick={() => setOpen(open === diff.path ? null : diff.path)} className={cn('flex h-11 w-full items-center gap-2 px-4 text-left text-[14.5px]', TAP)}>
              <ChevronRight className={cn('size-4 shrink-0 transition-transform', open === diff.path && 'rotate-90')} />
              <span className="shrink-0 font-medium">{baseName(diff.path)}</span>
              <span className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">{diff.path.slice(0, diff.path.lastIndexOf('/'))}</span>
              <DiffCount {...countDiff(diff)} />
            </button>
            {open === diff.path && <div className="site-fade"><DiffLines path={diff.path} lines={fileLines(worktree, diff.path)} changesOnly className="!text-[12.5px]" /></div>}
          </div>
        ))}
      </div>
    </>
  );
}

function WorkspaceScreen({ worktree, state, dispatch }: SurfaceProps & { worktree: DemoWorktree }) {
  const tab = (screen: 'files' | 'changes', label: string) => (
    <button
      type="button"
      aria-pressed={state.phone === screen}
      onClick={() => dispatch({ type: 'open-phone', screen })}
      className={cn('h-9 rounded-xl px-4', TAP, state.phone === screen ? 'bg-foreground/10 font-medium' : 'text-muted-foreground')}
    >
      {label}
    </button>
  );
  return (
    <>
      <div className="flex h-16 shrink-0 items-center gap-1 px-4 text-[15px]">
        {tab('files', 'Files')}
        {tab('changes', 'Changes')}
        <button type="button" aria-label="Back to the chat" data-tour="close" onClick={() => dispatch({ type: 'open-phone', screen: 'chat' })} className={cn('ml-auto flex size-10 items-center justify-center rounded-xl border border-foreground/15', TAP)}>
          <X className="size-5" />
        </button>
      </div>
      {state.phone === 'files' ? <PhoneFiles worktree={worktree} state={state} dispatch={dispatch} /> : <PhoneChanges key={worktree.id} worktree={worktree} />}
    </>
  );
}

function TasksScreen({ state, dispatch }: SurfaceProps) {
  const [shut, setShut] = useState<ReadonlySet<TaskStatus>>(new Set(['backlog', 'done']));
  return (
    <>
      <ScreenHeader title="Tasks"><ListFilter aria-hidden /><Plus aria-hidden /></ScreenHeader>
      <div className={LIST}>
        {TASK_STATUSES.map((status) => {
          const tasks = state.tasks.filter((t) => t.status === status);
          const closed = shut.has(status);
          return (
            <div key={status} className="pb-1.5">
              <button
                type="button"
                aria-expanded={!closed}
                onClick={() => {
                  const next = new Set(shut);
                  if (!next.delete(status)) next.add(status);
                  setShut(next);
                }}
                className={cn('flex h-11 w-full items-center gap-2.5 px-1 text-left text-[15px] font-medium', TAP)}
              >
                <ChevronRight className={cn('size-4 text-muted-foreground transition-transform', !closed && 'rotate-90')} />
                <TaskStatusIcon status={status} className="size-[18px]" />
                {taskStatus(status).label}
                <span className="font-normal text-muted-foreground">{tasks.length}</span>
              </button>
              {!closed && (
                <div className="space-y-2.5">
                  {tasks.map((task) => {
                    const session = state.sessions.find((s) => s.id === task.sessionId);
                    return (
                      <div key={task.id} className={cn('rounded-2xl px-4 py-3', CARD, task.sessionId?.startsWith('new-') && 'site-rise')}>
                        <p className="text-[15px] leading-snug">{task.title}</p>
                        <div className="mt-2 flex h-7 items-center gap-2 text-[12.5px] text-muted-foreground">
                          <PriorityBars level={task.priority} />
                          <ProjectIcon project={task.project} />
                          <span className="truncate">{PROJECTS[task.project].name}</span>
                          <span className="flex gap-1.5 text-foreground">{task.labels.slice(0, 1).map((label) => <LabelChip key={label} label={label} tinted />)}</span>
                          <span className="ml-auto flex items-center">
                            {session && <button type="button" aria-label={`Open the session for ${task.id}`} data-tour={`open:${session.id}`} onClick={() => dispatch({ type: 'open-session', id: session.id })} className={cn('flex items-center gap-1.5 rounded-full px-1.5 py-1', TAP)}><AgentMark agent={session.agent} size={15} /><StatusMark status={session.status} time="" /></button>}
                            {status === 'todo' && (
                              <button type="button" aria-label={`Start a session on ${task.id}`} data-tour={`start:${task.id}`} onClick={() => dispatch({ type: 'assign', id: task.id, to: 'claude' })} className={cn('flex size-7 items-center justify-center rounded-full bg-foreground/10 text-foreground', TAP)}>
                                <Play className="size-3.5" />
                              </button>
                            )}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

function AutomationsScreen({ state, dispatch }: SurfaceProps) {
  return (
    <>
      <ScreenHeader title="Automations"><ListFilter aria-hidden /><Plus aria-hidden /></ScreenHeader>
      <div className={cn(LIST, 'space-y-3 pt-1')}>
        {state.automations.map((a) => {
          const running = a.runs.some((r) => r.running);
          return (
            <div key={a.id} className={cn('flex items-center gap-2 rounded-2xl py-3 pl-2 pr-3', CARD)}>
              <button type="button" aria-label={`${a.enabled ? 'Pause' : 'Resume'} ${a.title}`} onClick={() => dispatch({ type: 'toggle-automation', id: a.id })} className={cn(ROUND, TAP)}>
                {running ? <WorkingSpinner size={20} /> : a.enabled ? <Circle className="size-[22px]" /> : <CirclePause className="size-[22px]" />}
              </button>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15.5px] font-medium">{a.title}</span>
                <span className="mt-0.5 block truncate text-[13px] text-foreground/80">{a.schedule}</span>
                <span className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
                  {a.enabled && <span className="size-1.5 rounded-full bg-success" />}
                  {running ? 'Running now' : a.enabled ? `Next · ${a.next}` : 'Paused'}
                </span>
              </span>
              <button type="button" disabled={running} aria-label={`Run ${a.title} now`} onClick={() => dispatch({ type: 'run-automation', id: a.id })} className={cn(ROUND, 'disabled:opacity-40', TAP)}>
                <Play className="size-[18px]" />
              </button>
            </div>
          );
        })}
      </div>
    </>
  );
}

const TABS: { screen: PhoneScreen; label: string; Icon: typeof Clock }[] = [
  { screen: 'sessions', label: 'Sessions', Icon: MessageCircle },
  { screen: 'tasks', label: 'Tasks', Icon: ListTodo },
  { screen: 'automations', label: 'Automations', Icon: Clock },
];

function Notice({ state, dispatch }: SurfaceProps) {
  const session = state.sessions.find((s) => s.id === state.notice?.sessionId);
  if (!state.notice || !session) return null;
  const locked = state.phone === 'lock';
  return (
    <button
      type="button"
      data-tour="phone:notice"
      onClick={() => dispatch({ type: 'open-session', id: session.id })}
      className={cn(
        'absolute inset-x-2.5 z-20 flex cursor-pointer items-center gap-2.5 rounded-[22px] px-3 py-2.5 text-left backdrop-blur-2xl',
        locked
          ? 'site-rise bottom-[124px] bg-[#0a1536]/45 text-white'
          : 'site-drop top-[56px] bg-white/85 shadow-[0_12px_40px_rgb(0_0_0/0.35)] dark:bg-[#3a4350]/85',
      )}
    >
      <Image src="/images/demo/vicoa.webp" alt="" width={32} height={32} className="rounded-[8px]" />
      <span className="min-w-0 flex-1 text-[13px] leading-[1.35]">
        <span className="flex items-baseline justify-between gap-2">
          <span className="truncate font-semibold">{AGENT_NAMES[session.agent]} needs your input</span>
          <span className="shrink-0 text-[11.5px] opacity-65">{agoLabel(state.notice.at, state.clock)}</span>
        </span>
        <span className="line-clamp-2">{noticeText(session)}</span>
      </span>
    </button>
  );
}

function LockScreen({ state, dispatch }: SurfaceProps) {
  const night = state.hour !== 'dawn';
  const sky = 'absolute inset-0 transition-opacity duration-[1600ms]';
  const round = 'flex size-[52px] items-center justify-center rounded-full bg-black/25 backdrop-blur-xl';
  return (
    <>
      <span aria-hidden className={cn(sky, 'bg-[linear-gradient(to_bottom,#1d3f8f,#4d8fd6_48%,#f6cdb0_82%,#16264f)]')} />
      <span aria-hidden className={cn(sky, 'bg-[linear-gradient(to_bottom,#04081c,#0c1c4c_55%,#1f3f86_85%,#070d22)]', !night && 'opacity-0')} />
      <button
        type="button"
        aria-label="Unlock the phone"
        onClick={() => dispatch({ type: 'open-phone', screen: state.view === 'automations' ? 'automations' : 'sessions' })}
        className="relative flex flex-1 cursor-pointer flex-col items-center pt-[66px] text-white"
      >
        <Lock aria-hidden className="size-[18px]" />
        <span className="mt-4 text-[19px] font-medium">Thursday, January 15</span>
        <span className="text-[92px] font-semibold leading-none tracking-[-0.045em] tabular-nums">{state.clock}</span>
        <span aria-hidden className="mb-11 mt-auto flex w-full justify-between px-11">
          <span className={round}><Flashlight className="size-5" /></span>
          <span className={round}><Camera className="size-5" /></span>
        </span>
      </button>
    </>
  );
}

/** Drawn at real phone size and scaled by `--fit`. `--crop` is how much of the bottom is cut off; content stays clear of it. */
function PhoneFrame({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div role="region" aria-label={label} data-phone className={cn('h-[calc(868px*var(--fit))] w-[calc(414px*var(--fit))]', className)}>
      <div className="site-app relative h-[868px] w-[414px] origin-top-left scale-(--fit) text-left text-foreground">
        {['-left-[3px] top-[150px] h-8', '-left-[3px] top-[205px] h-16', '-left-[3px] top-[283px] h-16', '-right-[3px] top-[235px] h-24'].map((place) => (
          <span key={place} aria-hidden className={cn('absolute w-1.5 rounded-full bg-linear-to-b from-zinc-300 via-zinc-500 to-zinc-300', place)} />
        ))}
        <div className="absolute inset-0 rounded-[66px] bg-[linear-gradient(135deg,#f4f4f5_0%,#8b8d94_22%,#e4e4e7_48%,#74767d_74%,#f4f4f5_100%)] p-[3.5px] shadow-[0_50px_110px_-24px_rgb(3_8_30/0.85)]">
          <div className="h-full rounded-[62.5px] bg-black p-[8.5px]">
            <div className="relative flex h-full flex-col overflow-hidden rounded-[54px] bg-[#f5f6f8] pb-[var(--crop,0px)] dark:bg-[#151b23]">
              <span aria-hidden className="absolute left-1/2 top-3 z-30 h-[31px] w-[108px] -translate-x-1/2 rounded-full bg-black" />
              {children}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function Phone({ run, state, dispatch, label = 'Interactive demo of the Vicoa phone app', className }: SurfaceProps & { run: number; label?: string; className?: string }) {
  const session = state.sessions.find((s) => s.id === state.activeId) ?? state.sessions[0];
  const tabbed = state.phone === 'sessions' || state.phone === 'tasks' || state.phone === 'automations';
  return (
    <PhoneFrame label={label} className={className}>
      {state.phone === 'lock' && <LockScreen state={state} dispatch={dispatch} />}
      <div className={state.phone === 'lock' ? 'absolute inset-x-0 top-0 text-white' : 'contents'}><StatusBar time={state.phone === 'lock' ? null : state.clock} /></div>
      <Notice state={state} dispatch={dispatch} />
      <div key={`${run}-${tabbed ? state.phone : `${session.id}-${state.phone === 'chat'}`}`} className={cn('site-fade flex min-h-0 flex-1 flex-col', state.phone === 'lock' && 'hidden')}>
        {state.phone === 'sessions' && <SessionsScreen state={state} dispatch={dispatch} />}
        {state.phone === 'chat' && <ChatScreen session={session} state={state} dispatch={dispatch} />}
        {(state.phone === 'files' || state.phone === 'changes') && <WorkspaceScreen worktree={worktreeOf(state, session)} state={state} dispatch={dispatch} />}
        {state.phone === 'preview' && <PreviewScreen session={session} onBack={() => dispatch({ type: 'open-phone', screen: 'chat' })} />}
        {state.phone === 'tasks' && <TasksScreen state={state} dispatch={dispatch} />}
        {state.phone === 'automations' && <AutomationsScreen state={state} dispatch={dispatch} />}
      </div>
      {tabbed && (
        <nav aria-label="Phone app" className="absolute bottom-[calc(1.75rem+var(--crop,0px))] left-1/2 z-10 flex -translate-x-1/2 gap-1 rounded-full border border-black/10 bg-white/80 p-1.5 shadow-[0_10px_30px_rgb(0_0_0/0.3)] backdrop-blur-xl dark:border-white/10 dark:bg-[#1c232c]/85">
          {TABS.map(({ screen, label, Icon }) => (
            <button
              key={screen}
              type="button"
              aria-label={label}
              aria-pressed={state.phone === screen}
              onClick={() => dispatch({ type: 'open-phone', screen })}
              className={cn('flex h-12 w-[58px] items-center justify-center rounded-full', TAP, state.phone === screen && 'bg-foreground/[0.12]')}
            >
              <Icon className="size-[22px]" />
            </button>
          ))}
        </nav>
      )}
      <span aria-hidden className={cn('absolute bottom-2 left-1/2 z-20 h-[5px] w-36 -translate-x-1/2 rounded-full', state.phone === 'lock' ? 'bg-white' : 'bg-foreground/45')} />
    </PhoneFrame>
  );
}
