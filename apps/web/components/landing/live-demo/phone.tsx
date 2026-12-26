'use client';

import type { Dispatch, ReactNode } from 'react';
import Image from 'next/image';
import { ChevronLeft, Clock, Ellipsis, Folder, ListTodo, MessageCircle, Mic, Play, Plus, X } from 'lucide-react';
import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import { cn } from '@/lib/utils';
import { AGENT_NAMES, type DemoAction, type DemoSession, type DemoState, type PhoneScreen } from './demo-state';
import { Toggle } from './desktop-window';
import {
  AgentMark,
  Composer,
  countDiff,
  DiffCount,
  DiffLines,
  LABEL_COLORS,
  PriorityBars,
  StatusMark,
  TASK_STATUSES,
  TaskStatusIcon,
  Transcript,
  taskStatus,
} from './parts';

type SurfaceProps = { state: DemoState; dispatch: Dispatch<DemoAction> };

function StatusBar() {
  return (
    <div aria-hidden className="flex h-9 shrink-0 items-center justify-between px-6 pt-1.5 text-[11px] font-semibold">
      <span>9:41</span>
      <span className="flex items-center gap-1">
        <svg viewBox="0 0 17 11" className="h-2.5 fill-current"><rect y="7" width="3" height="4" rx="0.8" /><rect x="4.6" y="4.7" width="3" height="6.3" rx="0.8" /><rect x="9.2" y="2.4" width="3" height="8.6" rx="0.8" /><rect x="13.8" width="3" height="11" rx="0.8" /></svg>
        <span className="flex h-2.5 w-5 items-center rounded-[3px] border border-current/50 p-px"><span className="h-full w-3/4 rounded-[1.5px] bg-current" /></span>
      </span>
    </div>
  );
}

function ScreenHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex shrink-0 items-center justify-between px-4 pb-2 pt-3">
      <span className="text-lg font-medium tracking-tight">{title}</span>
      {children}
    </div>
  );
}

function SessionsScreen({ state, dispatch }: SurfaceProps) {
  const workspaces = [...new Set(state.sessions.map((s) => s.workspace))];
  return (
    <>
      <ScreenHeader title="Vicoa" />
      <div className="site-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-16">
        {workspaces.map((workspace) => (
          <div key={workspace}>
            <p className="px-1 pb-1.5 pt-2 text-muted-foreground">{workspace}</p>
            <div className="space-y-1.5">
              {state.sessions.filter((s) => s.workspace === workspace).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => dispatch({ type: 'open-session', id: s.id })}
                  className={cn('flex w-full cursor-pointer items-center gap-2.5 rounded-2xl bg-foreground/[0.06] px-2.5 py-2 text-left transition-colors hover:bg-foreground/10', s.id.startsWith('new-') && 'site-rise')}
                >
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-foreground/[0.07]"><AgentMark agent={s.agent} size={14} /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12px]">{s.title}</span>
                    <span className="block truncate text-[10.5px] text-muted-foreground">{s.branch}</span>
                  </span>
                  <StatusMark status={s.status} time={s.time} />
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

function ChatScreen({ session, dispatch }: { session: DemoSession; dispatch: Dispatch<DemoAction> }) {
  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-2.5 pb-2 pt-2.5">
        <button type="button" aria-label="Back to sessions" onClick={() => dispatch({ type: 'open-phone', screen: 'sessions' })} className="cursor-pointer rounded-full p-1 transition-colors hover:bg-foreground/10">
          <ChevronLeft className="size-4" />
        </button>
        <span className="min-w-0 flex-1 text-center">
          <span className="block truncate text-[12.5px] font-medium">{session.title}</span>
          <span className="block truncate text-[10px] text-muted-foreground">{session.branch}</span>
        </span>
        <Ellipsis aria-hidden className="mx-1 size-4 text-muted-foreground" />
      </div>
      <Transcript
        session={session}
        onAnswer={(option) => dispatch({ type: 'answer', id: session.id, option })}
        className="px-3 py-3 text-[11.5px] leading-relaxed"
      />
      <Composer
        label={`Message ${AGENT_NAMES[session.agent]} from the phone`}
        placeholder="Type messages, @files, /skills"
        onSend={(text) => dispatch({ type: 'send', id: session.id, text })}
        className="mx-2 mb-5 rounded-2xl px-2 py-2 text-[11.5px]"
        controls={
          <span className="flex flex-1 items-center gap-1 text-muted-foreground">
            <Plus aria-hidden className="mx-1 size-3.5" />
            <button type="button" aria-label="Files and changes" onClick={() => dispatch({ type: 'open-phone', screen: 'changes' })} className="cursor-pointer rounded-full p-1 transition-colors hover:bg-foreground/10 hover:text-foreground">
              <Folder className="size-3.5" />
            </button>
            <Mic aria-hidden className="ml-auto mr-1 size-3.5" />
          </span>
        }
      />
    </>
  );
}

function ChangesScreen({ session, dispatch }: { session: DemoSession; dispatch: Dispatch<DemoAction> }) {
  return (
    <>
      <ScreenHeader title="Changes">
        <button type="button" aria-label="Close changes" onClick={() => dispatch({ type: 'open-phone', screen: 'chat' })} className="cursor-pointer rounded-full border border-border p-1.5 transition-colors hover:bg-foreground/10">
          <X className="size-3.5" />
        </button>
      </ScreenHeader>
      <div className="site-scroll min-h-0 flex-1 overflow-y-auto pb-6">
        {session.diffs.length === 0 && <p className="px-4 text-muted-foreground">No changes yet.</p>}
        {session.diffs.map((diff) => (
          <div key={diff.path} className="border-t border-border/60">
            <p className="flex items-center gap-2 px-4 py-2 text-[11.5px]">
              <span className="min-w-0 flex-1 truncate">{diff.path.split('/').at(-1)}</span>
              <DiffCount {...countDiff(diff)} />
            </p>
            <div className="text-[10px]"><DiffLines diff={diff} /></div>
          </div>
        ))}
      </div>
    </>
  );
}

function TasksScreen({ state, dispatch }: SurfaceProps) {
  return (
    <>
      <ScreenHeader title="Tasks" />
      <div className="site-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-16">
        {TASK_STATUSES.map((status) => {
          const tasks = state.tasks.filter((t) => t.status === status);
          return (
            <div key={status} className="pb-2">
              <p className="flex items-center gap-1.5 px-1 py-1.5"><TaskStatusIcon status={status} />{taskStatus(status).label}<span className="text-muted-foreground">{tasks.length}</span></p>
              <div className="space-y-1.5">
                {tasks.map((task) => (
                  <div key={task.id} className="rounded-2xl bg-foreground/[0.06] px-3 py-2">
                    <p className="text-[12px] leading-snug">{task.title}</p>
                    <div className="mt-1.5 flex items-center gap-1.5 text-[10.5px]">
                      <PriorityBars level={task.priority} />
                      <span className={cn('rounded-full px-1.5', LABEL_COLORS[task.label])}>{task.label}</span>
                      {status === 'todo' && (
                        <button type="button" onClick={() => dispatch({ type: 'start-task', id: task.id, agent: 'claude' })} className="ml-auto flex cursor-pointer items-center gap-1 rounded-full bg-foreground/10 px-2 py-0.5 transition-colors hover:bg-foreground/20">
                          <Play className="size-2.5" />Start session
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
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
      <ScreenHeader title="Automations" />
      <div className="site-scroll min-h-0 flex-1 space-y-1.5 overflow-y-auto px-3 pb-16">
        {state.automations.map((a) => {
          const running = a.runs.some((r) => r.running);
          return (
            <div key={a.id} className="rounded-2xl bg-foreground/[0.06] px-3 py-2.5">
              <div className="flex items-center gap-2">
                <AgentMark agent={a.agent} size={14} dim={!a.enabled} />
                <span className="min-w-0 flex-1 truncate text-[12px]">{a.title}</span>
                <Toggle on={a.enabled} label={`${a.title} on, from the phone`} onClick={() => dispatch({ type: 'toggle-automation', id: a.id })} />
              </div>
              <div className="mt-2 flex items-center justify-between text-[10.5px] text-muted-foreground">
                {a.enabled ? a.schedule : 'Paused'}
                <button type="button" disabled={running} onClick={() => dispatch({ type: 'run-automation', id: a.id })} className="flex cursor-pointer items-center gap-1 rounded-full bg-foreground/10 px-2 py-0.5 text-foreground transition-colors hover:bg-foreground/20 disabled:cursor-default">
                  {running ? <WorkingSpinner size={9} /> : <Play className="size-2.5" />}
                  {running ? 'Running' : 'Run now'}
                </button>
              </div>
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
  return (
    <button
      type="button"
      onClick={() => dispatch({ type: 'open-session', id: session.id })}
      className="site-drop absolute inset-x-2 top-9 z-20 flex cursor-pointer items-center gap-2.5 rounded-2xl border border-border/60 bg-menu/95 px-2.5 py-2 text-left shadow-xl backdrop-blur"
    >
      <Image src="/images/vicoa-light.webp" alt="" width={28} height={28} className="rounded-lg" />
      <span className="min-w-0">
        <span className="block truncate text-[11px] font-semibold">
          {AGENT_NAMES[session.agent]} {state.notice.reason === 'input' ? 'needs your input' : 'is done'}
        </span>
        <span className="block truncate text-[10.5px] text-muted-foreground">{session.title}</span>
      </span>
    </button>
  );
}

export function Phone({ state, dispatch, className }: SurfaceProps & { className?: string }) {
  const session = state.sessions.find((s) => s.id === state.activeId) ?? state.sessions[0];
  const tabbed = state.phone !== 'chat' && state.phone !== 'changes';
  return (
    <div
      role="region"
      aria-label="Interactive demo of the Vicoa phone app"
      className={cn('rounded-[2.6rem] bg-linear-to-b from-zinc-500 via-zinc-700 to-zinc-600 p-[2px] shadow-[0_40px_80px_-24px_rgb(3_8_30/0.8)]', className)}
    >
      <div className="h-full rounded-[2.5rem] bg-black p-[7px]">
        <div className="relative flex h-full flex-col overflow-hidden rounded-[2.05rem] bg-surface-canvas text-left text-[11.5px] text-foreground">
          <span aria-hidden className="absolute left-1/2 top-2 z-30 h-[18px] w-[68px] -translate-x-1/2 rounded-full bg-black" />
          <StatusBar />
          <Notice state={state} dispatch={dispatch} />
          <div key={state.phone} className="site-fade flex min-h-0 flex-1 flex-col">
            {state.phone === 'sessions' && <SessionsScreen state={state} dispatch={dispatch} />}
            {state.phone === 'chat' && <ChatScreen session={session} dispatch={dispatch} />}
            {state.phone === 'changes' && <ChangesScreen session={session} dispatch={dispatch} />}
            {state.phone === 'tasks' && <TasksScreen state={state} dispatch={dispatch} />}
            {state.phone === 'automations' && <AutomationsScreen state={state} dispatch={dispatch} />}
          </div>
          {tabbed && (
            <nav aria-label="Phone app" className="absolute bottom-5 left-1/2 z-10 flex -translate-x-1/2 gap-1 rounded-full border border-border/60 bg-menu/90 p-1 shadow-lg backdrop-blur">
              {TABS.map(({ screen, label, Icon }) => (
                <button
                  key={screen}
                  type="button"
                  aria-label={label}
                  aria-pressed={state.phone === screen}
                  onClick={() => dispatch({ type: 'open-phone', screen })}
                  className={cn('cursor-pointer rounded-full px-3 py-1.5 transition-colors', state.phone === screen ? 'bg-foreground/15' : 'text-muted-foreground hover:text-foreground')}
                >
                  <Icon className="size-3.5" />
                </button>
              ))}
            </nav>
          )}
          <span aria-hidden className="absolute bottom-1.5 left-1/2 z-20 h-1 w-24 -translate-x-1/2 rounded-full bg-foreground/40" />
        </div>
      </div>
    </div>
  );
}
