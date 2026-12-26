'use client';

import { useEffect, useRef, useState, type Dispatch, type ReactNode } from 'react';
import { ArrowUp, Check, ChevronRight, ThumbsUp, UserRound } from 'lucide-react';
import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import { cn } from '@/lib/utils';
import {
  AGENT_NAMES, AGENTS, isAgent, nameOf, PROJECTS,
  type DemoAction, type DemoEvent, type DemoSession, type DemoState, type DemoTask, type PersonId, type Principal,
} from './demo-state';
import { AgentMark, LabelChip, PrincipalMark, PriorityBars, ProjectIcon, RichText, StatusMark, taskStatus, TaskStatusIcon } from './parts';

type TaskProps = { task: DemoTask; state: DemoState; dispatch: Dispatch<DemoAction> };

const PRIORITIES = { 1: 'Low', 2: 'Medium', 3: 'High', 4: 'Urgent' } as const;
const PERSON_IDS: PersonId[] = ['nick', 'maya'];
const PILL = 'flex w-fit items-center gap-2 rounded-md px-2 py-1';

function Comment({ event, onLike, onOpenFile }: { event: Extract<DemoEvent, { kind: 'comment' }>; onLike: () => void; onOpenFile: (path: string) => void }) {
  const { from, text, time, likes } = event;
  return (
    <div className="rounded-lg border border-border bg-card px-4 py-3">
      <p className="flex items-center gap-2">
        <PrincipalMark who={from} className="size-5" />
        <span className="text-sm font-medium">{nameOf(from)}</span>
        {isAgent(from) && <span className="rounded bg-foreground/[0.08] px-1 text-[10px] leading-4 text-muted-foreground">agent</span>}
        <span className="text-[11px] text-muted-foreground">{time}</span>
      </p>
      <div className="mt-2 text-sm leading-relaxed"><RichText text={text} onOpenFile={onOpenFile} /></div>
      <button
        type="button"
        aria-label="Like"
        aria-pressed={likes.includes('nick')}
        onClick={onLike}
        className={cn(
          'mt-2.5 flex cursor-pointer items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] transition-colors hover:border-foreground/30',
          likes.includes('nick') ? 'border-sky-500/50 bg-sky-500/10' : 'border-border text-muted-foreground',
        )}
      >
        {likes.length > 0 ? <><span className="text-xs leading-none">👍</span>{likes.length}</> : <ThumbsUp className="size-3" />}
      </button>
    </div>
  );
}

function SessionCard({ session, onOpen }: { session: DemoSession; onOpen: () => void }) {
  const working = session.status === 'working';
  return (
    <div className="flex items-center gap-2.5 rounded-lg border border-border bg-card px-4 py-2.5">
      <AgentMark agent={session.agent} size={15} />
      <span className="min-w-0 flex-1 truncate text-[13px]">{session.title}</span>
      {working && <span className="text-[11px] text-green-600 dark:text-green-400">running</span>}
      <StatusMark status={session.status} time={session.time} />
      <button
        type="button"
        data-tour={`open:${session.id}`}
        onClick={onOpen}
        className="ml-1 cursor-pointer rounded-md border border-border px-2 py-0.5 transition-colors hover:bg-foreground/10"
      >
        Open
      </button>
    </div>
  );
}

const MENTIONING = /@(\w*)$/;

function CommentComposer({ onSend }: { onSend: (text: string) => void }) {
  const [text, setText] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const mention = MENTIONING.exec(text)?.[1].toLowerCase();
  const offered = mention === undefined ? [] : AGENTS.filter((agent) => AGENT_NAMES[agent].toLowerCase().startsWith(mention));
  return (
    <form
      className="relative mt-3 flex items-center rounded-lg border border-border bg-composer py-2 pl-4 pr-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSend(text);
        setText('');
      }}
    >
      {offered.length > 0 && (
        <span className="site-pop absolute bottom-full left-3 mb-1.5 w-44 origin-bottom-left rounded-lg border border-menu-border bg-menu p-1 shadow-xl">
          {offered.map((agent) => (
            <button
              key={agent}
              type="button"
              onClick={() => {
                setText(text.replace(MENTIONING, `@${AGENT_NAMES[agent]} `));
                inputRef.current?.focus({ preventScroll: true });
              }}
              className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left transition-colors hover:bg-foreground/10"
            >
              <PrincipalMark who={agent} />
              {AGENT_NAMES[agent]}
            </button>
          ))}
        </span>
      )}
      <input
        ref={inputRef}
        value={text}
        onChange={(e) => setText(e.target.value)}
        aria-label="Leave a comment"
        placeholder="Leave a comment, or @mention an agent to put it to work"
        className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground/60"
      />
      <button type="submit" aria-label="Send comment" disabled={!text.trim()} className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity disabled:cursor-default disabled:opacity-45">
        <ArrowUp className="size-3.5" />
      </button>
    </form>
  );
}

function AssigneePicker({ task, state, dispatch }: TaskProps) {
  const option = (who: Principal | null) => (
    <button
      key={who ?? 'none'}
      type="button"
      data-tour={`assign:${who ?? 'none'}`}
      onClick={() => dispatch({ type: 'assign', id: task.id, to: who })}
      className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left transition-colors hover:bg-foreground/10"
    >
      {who ? <PrincipalMark who={who} /> : <UserRound className="size-4 text-muted-foreground" />}
      <span className="flex-1">{who ? nameOf(who) : 'Unassigned'}</span>
      {task.assignee === who && <Check className="size-3.5" />}
    </button>
  );
  return (
    <div className="relative">
      <button
        type="button"
        aria-label="Change the assignee"
        aria-expanded={state.assigning}
        data-tour="assignee"
        onClick={() => dispatch({ type: 'pick-assignee', open: !state.assigning })}
        className={cn(PILL, 'cursor-pointer transition-colors hover:bg-foreground/10', state.assigning && 'bg-foreground/10')}
      >
        {task.assignee ? <PrincipalMark who={task.assignee} /> : <UserRound className="size-4 text-muted-foreground" />}
        {task.assignee ? nameOf(task.assignee) : <span className="text-muted-foreground">Assign</span>}
      </button>
      {state.assigning && (
        <div className="site-pop absolute right-0 top-full z-20 mt-1 w-56 origin-top-right rounded-lg border border-menu-border bg-menu p-1 text-[13px] shadow-xl">
          {option(null)}
          <p className="px-2 pb-1 pt-2 text-[11px] text-muted-foreground">People</p>
          {PERSON_IDS.map(option)}
          <p className="px-2 pb-1 pt-2 text-[11px] text-muted-foreground">Agents</p>
          {AGENTS.map(option)}
        </div>
      )}
    </div>
  );
}

function RailGroup({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="border-b border-border/60 pb-3.5 last:border-b-0">
      <p className="px-2 pb-1.5 text-[0.8rem] text-muted-foreground">{name}</p>
      <div className="space-y-0.5">{children}</div>
    </div>
  );
}

export function TaskDetails({ task, state, dispatch }: TaskProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  // Events that were there when the page opened don't animate in.
  const [before] = useState(task.events.length);
  const session = state.sessions.find((s) => s.id === task.sessionId);
  const open = (id: string) => dispatch({ type: 'open-session', id });
  const openFile = (path: string) => {
    if (!session) return;
    open(session.id);
    dispatch({ type: 'open-tab', tab: `diff:${path}` });
  };

  useEffect(() => {
    const box = boxRef.current;
    if (box && task.events.length > before) box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
  }, [task.events.length, before]);

  return (
    <section className="site-fade flex min-w-0 flex-1 flex-col bg-surface-canvas">
      <div ref={boxRef} className="site-bare min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-5xl gap-8 px-7 pb-10 pt-5">
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-1.5 text-muted-foreground">
              <button type="button" data-tour="board" onClick={() => dispatch({ type: 'open-task', id: null })} className="cursor-pointer transition-colors hover:text-foreground">Tasks</button>
              <ChevronRight className="size-3" />
              <ProjectIcon project={task.project} className="size-3.5" />
              {PROJECTS[task.project].name}
              <ChevronRight className="size-3" />
              <span className="text-foreground">{task.id}</span>
            </p>
            <h3 className="mt-4 text-xl font-medium">{task.title}</h3>
            {task.text && <p className="mt-2.5 text-sm leading-relaxed text-foreground/85">{task.text}</p>}
            <div className="mt-6 space-y-3 border-t border-border pt-5">
              {task.events.map((event, i) => {
                const ran = event.kind === 'session' && state.sessions.find((s) => s.id === event.sessionId);
                return (
                  <div key={i} className={i >= before ? 'site-rise' : undefined}>
                    {event.kind === 'comment' && <Comment event={event} onLike={() => dispatch({ type: 'like', id: task.id, event: i })} onOpenFile={openFile} />}
                    {event.kind === 'activity' && (
                      <p className="flex items-center gap-2 px-1 py-0.5 text-muted-foreground">
                        <PrincipalMark who={event.from} />
                        <span><span className="text-foreground/85">{nameOf(event.from)}</span> {event.text}</span>
                        <span className="text-[11px] opacity-70">{event.time}</span>
                      </p>
                    )}
                    {ran && <SessionCard session={ran} onOpen={() => open(ran.id)} />}
                  </div>
                );
              })}
            </div>
            <CommentComposer onSend={(text) => dispatch({ type: 'comment', id: task.id, text })} />
          </div>

          <aside className="w-52 shrink-0 space-y-3.5 pt-9 text-[13px]">
            <RailGroup name="Properties">
              <p key={task.status} className={cn(PILL, 'site-fade')}><TaskStatusIcon status={task.status} className="size-4" />{taskStatus(task.status).label}</p>
              <p className={PILL}><PriorityBars level={task.priority} />{PRIORITIES[task.priority]}</p>
              <AssigneePicker task={task} state={state} dispatch={dispatch} />
              {session?.status === 'working' && (
                <p className="site-pop ml-2 mt-1.5 flex w-fit items-center gap-1.5 rounded-full bg-primary/10 px-2 py-0.5 text-[11px]">
                  <WorkingSpinner size={11} />
                  {AGENT_NAMES[session.agent]} working
                </p>
              )}
            </RailGroup>
            <RailGroup name="Project"><p className={PILL}><ProjectIcon project={task.project} />{PROJECTS[task.project].name}</p></RailGroup>
            <RailGroup name="Labels"><p className="flex flex-wrap gap-1.5 px-2">{task.labels.map((label) => <LabelChip key={label} label={label} />)}</p></RailGroup>
          </aside>
        </div>
      </div>
    </section>
  );
}
