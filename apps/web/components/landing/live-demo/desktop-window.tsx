'use client';

import { useEffect, useRef, useState, type Dispatch, type ReactNode } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  FileCode,
  Folder,
  GitBranch,
  ListTodo,
  PanelLeft,
  PanelRight,
  Play,
  Plus,
  Search,
  Smartphone,
  User,
  Zap,
} from 'lucide-react';
import { AutomationIcon } from '@/components/dashboard/automation-icon';
import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import { UsageRing } from '@/components/usage/usage-ring';
import { cn } from '@/lib/utils';
import { DEMO_FILES, DEMO_MODELS } from './demo-content';
import {
  AGENT_NAMES,
  type AgentId,
  type DemoAction,
  type DemoSession,
  type DemoState,
  type DemoTask,
  type PanelTab,
} from './demo-state';
import { runDemoCommand } from './demo-terminal';
import {
  AgentMark,
  Code,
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

const AGENTS: AgentId[] = ['claude', 'codex', 'opencode', 'gemini'];
const ROW = 'flex w-full cursor-pointer items-center rounded-md text-left transition-colors hover:bg-foreground/[0.06]';
const ROW_SELECTED = 'bg-foreground/[0.08] dark:bg-foreground/10';

function NavRow({ icon, label, selected, onClick, end }: {
  icon: ReactNode;
  label: string;
  selected?: boolean;
  onClick: () => void;
  end?: ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} className={cn(ROW, 'gap-2 px-2 py-1.5 [&>svg]:size-3.5', selected && ROW_SELECTED)}>
      {icon}
      {label}
      {end}
    </button>
  );
}

function Sidebar({ state, dispatch, onPhone }: SurfaceProps & { onPhone: () => void }) {
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState<string | null>(null);
  const needle = (query ?? '').trim().toLowerCase();
  const listed = state.sessions.filter((s) => `${s.title} ${s.branch}`.toLowerCase().includes(needle));
  const workspaces = [...new Set(listed.map((s) => s.workspace))];

  const toggle = (id: string) =>
    setFolded((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <aside className="flex w-[212px] shrink-0 flex-col border-r border-border bg-surface-nav">
      <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border/60 px-3">
        <span className="size-2.5 rounded-full bg-[#ff5f57]" />
        <span className="size-2.5 rounded-full bg-[#febc2e]" />
        <span className="size-2.5 rounded-full bg-[#28c840]" />
        <span className="ml-3 text-[13px]">Vicoa</span>
        <PanelLeft className="size-3.5 text-muted-foreground" />
      </div>

      <div className="shrink-0 px-1.5 py-1">
        <NavRow icon={<Plus />} label="New Session" selected={state.view === 'new'} onClick={() => dispatch({ type: 'open-view', view: 'new' })} />
        <NavRow icon={<Smartphone />} label="Vicoa Mobile" onClick={onPhone} />
        <NavRow icon={<ListTodo />} label="Tasks" selected={state.view === 'tasks'} onClick={() => dispatch({ type: 'open-view', view: 'tasks' })} />
        <NavRow icon={<AutomationIcon />} label="Automations" selected={state.view === 'automations'} onClick={() => dispatch({ type: 'open-view', view: 'automations' })} />
        {query === null ? (
          <NavRow icon={<Search />} label="Search" onClick={() => setQuery('')} />
        ) : (
          <label className="flex items-center gap-2 rounded-md bg-foreground/[0.06] px-2 py-1.5">
            <Search className="size-3.5 shrink-0" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setQuery(null)}
              onBlur={() => query === '' && setQuery(null)}
              placeholder="Search sessions"
              aria-label="Search sessions"
              className="w-full min-w-0 bg-transparent outline-none placeholder:text-muted-foreground/60"
            />
          </label>
        )}
      </div>

      <div className="site-scroll min-h-0 flex-1 overflow-y-auto border-t border-border/60 px-1.5 pb-2 pt-1">
        {workspaces.length === 0 && <p className="px-2 py-3 text-muted-foreground">No sessions match.</p>}
        {workspaces.map((workspace) => (
          <div key={workspace} className="mt-1.5">
            <p className="flex items-center gap-1 px-2 py-1 text-muted-foreground">
              {workspace}
              <ChevronDown className="size-3" />
            </p>
            {listed.filter((s) => s.workspace === workspace).map((session) => {
              const closed = folded.has(session.id);
              const selected = state.view === 'chat' && state.activeId === session.id;
              return (
                <div key={session.id} className={session.id.startsWith('new-') ? 'site-rise' : undefined}>
                  <button
                    type="button"
                    aria-expanded={!closed}
                    onClick={() => toggle(session.id)}
                    className={cn(ROW, 'gap-1.5 px-2 py-1 text-[11px] text-muted-foreground')}
                  >
                    <GitBranch className="size-3 shrink-0" />
                    <span className="truncate">{session.branch}</span>
                    {closed && <span className="ml-auto"><StatusMark status={session.status} time="" /></span>}
                  </button>
                  {!closed && (
                    <button
                      type="button"
                      onClick={() => dispatch({ type: 'open-session', id: session.id })}
                      className={cn(ROW, 'gap-1.5 py-1.5 pl-3 pr-2', selected && ROW_SELECTED)}
                    >
                      <AgentMark agent={session.agent} size={12} />
                      <span className="min-w-0 flex-1 truncate">{session.title}</span>
                      <StatusMark status={session.status} time={session.time} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <div className="shrink-0 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
        <div className="flex items-center gap-3 pb-2">
          <span className="flex items-center gap-1.5"><AgentMark agent="claude" size={12} /><UsageRing pct={38} size={12} />38%</span>
          <span className="flex items-center gap-1.5"><AgentMark agent="codex" size={12} /><UsageRing pct={62} size={12} />62%</span>
        </div>
        <span className="flex items-center gap-1.5"><User className="size-3" />you@example.com</span>
      </div>
    </aside>
  );
}

function ModelChip({ agent }: { agent: AgentId }) {
  const models: readonly string[] = DEMO_MODELS[agent];
  const [picked, setPicked] = useState({ agent, index: 0 });
  const index = picked.agent === agent ? picked.index : 0;
  return (
    <button
      type="button"
      title="Switch model"
      onClick={() => setPicked({ agent, index: (index + 1) % models.length })}
      className="flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
    >
      <AgentMark agent={agent} size={12} />
      {models[index]}
      <ChevronDown className="size-3" />
    </button>
  );
}

function ChatPane({ session, state, dispatch }: SurfaceProps & { session: DemoSession }) {
  return (
    <section className="flex min-w-0 flex-1 flex-col bg-surface-canvas">
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
        <AgentMark agent={session.agent} size={14} />
        <span className="truncate text-[13px]">{session.title}</span>
        <span className="flex min-w-0 items-center gap-1 text-muted-foreground">
          <GitBranch className="size-3 shrink-0" />
          <span className="truncate">{session.branch}</span>
        </span>
        <button
          type="button"
          aria-label={state.panel ? 'Close the side panel' : 'Open the side panel'}
          onClick={() => dispatch({ type: 'open-panel', tab: state.panel ? null : 'changes' })}
          className="ml-auto cursor-pointer rounded-md p-1 text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
        >
          <PanelRight className="size-3.5" />
        </button>
      </header>
      <Transcript
        session={session}
        onAnswer={(option) => dispatch({ type: 'answer', id: session.id, option })}
        className="px-[max(1.25rem,calc(50%-20rem))] py-4 text-[13px] leading-relaxed"
      />
      <Composer
        label={`Message ${AGENT_NAMES[session.agent]}`}
        placeholder="Type messages, @files, /skills or commands"
        onSend={(text) => dispatch({ type: 'send', id: session.id, text })}
        typing={state.typing === session.id ? session.followUp?.prompt : undefined}
        className="mx-[max(0.75rem,calc(50%-20.5rem))] mb-3 px-3 py-2.5 text-[13px]"
        controls={
          <span className="flex items-center gap-0.5 text-[11.5px]">
            <Plus className="mx-1 size-3.5 text-muted-foreground" />
            <ModelChip agent={session.agent} />
            <span className="flex items-center gap-1 px-1 text-muted-foreground"><Zap className="size-3" />Auto mode</span>
          </span>
        }
      />
    </section>
  );
}

function ChangesPanel({ session }: { session: DemoSession }) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [atOpen] = useState(session.diffs.length);
  if (session.diffs.length === 0) {
    return <p className="p-4 text-muted-foreground">No changes yet. They show up here as the agent edits files.</p>;
  }
  return (
    <>
      <p className="flex items-center gap-1.5 border-b border-border px-3 py-2">
        <GitBranch className="size-3" />
        {session.branch}
      </p>
      <p className="border-b border-border px-3 py-1.5 text-[11px] text-muted-foreground">Unstaged · {session.diffs.length}</p>
      <div className="site-scroll min-h-0 flex-1 overflow-y-auto">
        {session.diffs.map((diff, i) => {
          const open = !closed.has(diff.path);
          const slash = diff.path.lastIndexOf('/');
          return (
            <div key={diff.path} className={cn('border-b border-border', i >= atOpen && 'site-rise')}>
              <button
                type="button"
                aria-expanded={open}
                onClick={() =>
                  setClosed((prev) => {
                    const next = new Set(prev);
                    if (!next.delete(diff.path)) next.add(diff.path);
                    return next;
                  })
                }
                className="flex w-full cursor-pointer items-center gap-1.5 px-2.5 py-2 text-left transition-colors hover:bg-foreground/[0.04]"
              >
                <ChevronRight className={cn('size-3 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
                <span className="shrink-0">{diff.path.slice(slash + 1)}</span>
                <span className="min-w-0 flex-1 truncate text-right text-[11px] text-muted-foreground">{diff.path.slice(0, Math.max(0, slash))}</span>
                <DiffCount {...countDiff(diff)} />
              </button>
              <div className={cn('grid transition-[grid-template-rows] duration-300', open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')}>
                <div className="overflow-hidden"><DiffLines diff={diff} /></div>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

function FilesPanel() {
  const [path, setPath] = useState(DEMO_FILES[0].path);
  const file = DEMO_FILES.find((f) => f.path === path) ?? DEMO_FILES[0];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-border py-1.5">
        {DEMO_FILES.map((f) => (
          <button
            key={f.path}
            type="button"
            onClick={() => setPath(f.path)}
            className={cn('flex w-full cursor-pointer items-center gap-1.5 px-3 py-1 text-left transition-colors hover:bg-foreground/[0.04]', f.path === file.path && 'bg-foreground/[0.08]')}
          >
            <FileCode className="size-3 shrink-0 text-muted-foreground" />
            <span className="truncate">{f.path}</span>
          </button>
        ))}
      </div>
      <pre key={file.path} className="site-mono site-scroll site-fade min-h-0 flex-1 overflow-auto p-3 text-[11px] leading-[1.75]">
        <Code code={file.code} />
      </pre>
    </div>
  );
}

type TerminalLine = { input?: string; output: string[] };

function TerminalPanel({ branch }: { branch: string }) {
  const [lines, setLines] = useState<TerminalLine[]>([
    { input: 'pnpm test', output: ['✓ auth/passkey.test.ts (12)', '✓ cart/total.test.ts (24)', '✓ search/query.test.ts (9)', 'Test Files  3 passed (3)'] },
  ]);
  const [input, setInput] = useState('');
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight;
  }, [lines]);
  return (
    <div
      ref={boxRef}
      className="site-mono site-scroll dark min-h-0 flex-1 overflow-y-auto bg-[#14181f] p-3 text-[11px] leading-[1.75] text-slate-200"
      onClick={(e) => e.currentTarget.querySelector('input')?.focus({ preventScroll: true })}
    >
      {lines.map((line, i) => (
        <div key={i}>
          {line.input !== undefined && (
            <p><span className="text-emerald-400">❯</span> {line.input}</p>
          )}
          {line.output.map((text, j) => (
            <p key={j} className={cn('whitespace-pre-wrap', text.startsWith('✓') ? 'text-emerald-300' : 'text-slate-400')}>{text}</p>
          ))}
        </div>
      ))}
      <form
        className="flex gap-[1ch]"
        onSubmit={(e) => {
          e.preventDefault();
          const output = runDemoCommand(input, branch);
          setLines(output === 'clear' ? [] : [...lines, { input, output }]);
          setInput('');
        }}
      >
        <span className="text-emerald-400">❯</span>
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

const PANEL_TABS: { id: PanelTab; label: string }[] = [
  { id: 'files', label: 'Files' },
  { id: 'changes', label: 'Changes' },
  { id: 'terminal', label: 'Terminal' },
];

function SidePanel({ session, state, dispatch }: SurfaceProps & { session: DemoSession }) {
  return (
    <aside
      aria-hidden={state.panel === null}
      inert={state.panel === null}
      className={cn(
        'hidden shrink-0 overflow-hidden border-border bg-panel transition-[width] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] @3xl:block',
        state.panel ? 'w-[336px] border-l' : 'w-0',
      )}
    >
      <div className="flex h-full w-[336px] flex-col">
        <div className="flex h-10 shrink-0 items-center gap-0.5 border-b border-border px-2">
          {PANEL_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-pressed={state.panel === tab.id}
              onClick={() => dispatch({ type: 'open-panel', tab: tab.id })}
              className={cn(
                'cursor-pointer rounded-md px-2.5 py-1 transition-colors',
                state.panel === tab.id ? 'bg-foreground/10 text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
        {state.panel === 'changes' && <ChangesPanel key={session.id} session={session} />}
        {state.panel === 'files' && <FilesPanel />}
        {state.panel === 'terminal' && <TerminalPanel key={session.id} branch={session.branch} />}
      </div>
    </aside>
  );
}

function PageHeader({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <header className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-4 [&>svg]:size-3.5">
      {icon}
      <span className="text-[13px] font-medium">{title}</span>
      {children}
    </header>
  );
}

function TaskCard({ task, session, dispatch }: { task: DemoTask; session?: DemoSession; dispatch: Dispatch<DemoAction> }) {
  const [picking, setPicking] = useState(false);
  return (
    <div className="group/card rounded-lg border border-border/60 bg-card p-2.5 shadow-xs transition-colors hover:border-foreground/20">
      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <PriorityBars level={task.priority} />
        {task.id}
      </p>
      <p className={cn('mt-1 text-[12.5px] font-medium leading-snug', task.status === 'done' && 'text-muted-foreground')}>{task.title}</p>
      <div className="mt-2 flex min-h-5 flex-wrap items-center gap-1.5 text-[11px]">
        <span className={cn('rounded-full px-1.5 py-px', LABEL_COLORS[task.label])}>{task.label}</span>
        {session && (
          <button
            type="button"
            onClick={() => dispatch({ type: 'open-session', id: session.id })}
            className="site-pop ml-auto flex cursor-pointer items-center gap-1.5 rounded-full bg-foreground/[0.07] px-1.5 py-0.5 text-muted-foreground hover:text-foreground"
            aria-label={`Open the session for ${task.id}`}
          >
            <AgentMark agent={session.agent} size={11} />
            {session.status === 'working' ? <WorkingSpinner size={10} /> : <StatusMark status={session.status} time="ready" />}
          </button>
        )}
        {task.status === 'todo' && !picking && (
          <button
            type="button"
            onClick={() => setPicking(true)}
            className="ml-auto flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border border-border px-2 py-0.5 text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground"
          >
            <Play className="size-2.5" />
            Start session
          </button>
        )}
      </div>
      {task.status === 'todo' && picking && (
        <div className="site-rise mt-2 grid grid-cols-2 gap-1 border-t border-border pt-2 text-[11px]">
          {AGENTS.map((agent) => (
            <button
              key={agent}
              type="button"
              onClick={() => dispatch({ type: 'start-task', id: task.id, agent })}
              className="flex cursor-pointer items-center gap-1.5 rounded-md bg-foreground/[0.05] px-1.5 py-1 transition-colors hover:bg-foreground/10"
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

function TasksPane({ state, dispatch }: SurfaceProps) {
  return (
    <section className="flex min-w-0 flex-1 flex-col bg-surface-canvas">
      <PageHeader icon={<ListTodo />} title="Tasks">
        <span className="rounded-md bg-foreground/[0.08] px-2 py-1">All tasks</span>
      </PageHeader>
      <div className="site-scroll flex min-h-0 flex-1 gap-2.5 overflow-x-auto p-2.5">
        {TASK_STATUSES.map((status) => {
          const tasks = state.tasks.filter((t) => t.status === status);
          return (
            <div key={status} className={cn('flex min-w-[178px] flex-1 flex-col rounded-xl p-2', taskStatus(status).column)}>
              <p className="flex items-center gap-1.5 px-1 pb-2 pt-0.5 font-medium">
                <TaskStatusIcon status={status} />
                {taskStatus(status).label}
                <span className="font-normal text-muted-foreground">{tasks.length}</span>
              </p>
              <div className="site-scroll min-h-0 flex-1 space-y-2 overflow-y-auto">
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

export function Toggle({ on, label, onClick }: { on: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onClick}
      className={cn('flex h-4 w-7 shrink-0 cursor-pointer items-center rounded-full px-0.5 transition-colors duration-300', on ? 'bg-sky-500' : 'bg-foreground/20')}
    >
      <span className={cn('size-3 rounded-full bg-white shadow transition-transform duration-300', on && 'translate-x-3')} />
    </button>
  );
}

function Field({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-border px-3 py-2 last:border-b-0">
      <span className="text-muted-foreground">{name}</span>
      <span className="flex items-center gap-1.5">{children}</span>
    </div>
  );
}

function AutomationsPane({ state, dispatch }: SurfaceProps) {
  const open = state.automations.find((a) => a.id === state.automationId) ?? state.automations[0];
  const running = open.runs.some((r) => r.running);
  return (
    <section className="flex min-w-0 flex-1 bg-surface-canvas">
      <div className="flex w-[232px] shrink-0 flex-col border-r border-border">
        <PageHeader icon={<AutomationIcon />} title="Automations" />
        {state.automations.map((a) => (
          <button
            key={a.id}
            type="button"
            onClick={() => dispatch({ type: 'open-automation', id: a.id })}
            className={cn('flex cursor-pointer items-center gap-2.5 border-b border-border px-3 py-2.5 text-left transition-colors hover:bg-foreground/[0.04]', a.id === open.id && 'bg-foreground/[0.08]')}
          >
            <AgentMark agent={a.agent} size={14} dim={!a.enabled} />
            <span className={cn('min-w-0 flex-1', !a.enabled && 'opacity-55')}>
              <span className="block truncate text-[12.5px]">{a.title}</span>
              <span className="block truncate text-[11px] text-muted-foreground">{a.enabled ? a.schedule : 'Paused'}</span>
            </span>
            {a.runs.some((r) => r.running) && <WorkingSpinner size={12} />}
          </button>
        ))}
      </div>
      <div key={open.id} className="site-scroll site-fade min-w-0 flex-1 overflow-y-auto px-5 py-4">
        <div className="flex items-center gap-3">
          <h3 className="text-base font-medium">{open.title}</h3>
          <Toggle on={open.enabled} label={`${open.title} on`} onClick={() => dispatch({ type: 'toggle-automation', id: open.id })} />
          <button
            type="button"
            disabled={running}
            onClick={() => dispatch({ type: 'run-automation', id: open.id })}
            className="ml-auto flex cursor-pointer items-center gap-1.5 rounded-md bg-primary px-2.5 py-1 text-primary-foreground transition-opacity disabled:cursor-default disabled:opacity-50"
          >
            {running ? <WorkingSpinner size={11} /> : <Play className="size-3" />}
            {running ? 'Running' : 'Run now'}
          </button>
        </div>
        <p className="mt-3 rounded-lg border border-border bg-foreground/[0.03] px-3 py-2.5 text-[13px] leading-relaxed">{open.prompt}</p>
        <div className="mt-3 rounded-lg border border-border bg-foreground/[0.03]">
          <Field name="Runs on">Mac mini<span className="size-1.5 rounded-full bg-success" /></Field>
          <Field name="Agent"><AgentMark agent={open.agent} size={12} />{AGENT_NAMES[open.agent]}</Field>
          <Field name="Repeat">{open.schedule}</Field>
        </div>
        <p className="mb-1.5 mt-4 text-muted-foreground">Run history</p>
        <div className="rounded-lg border border-border bg-foreground/[0.03]">
          {open.runs.map((run) => (
            <div key={run.id} className={cn('flex items-center gap-2 border-b border-border px-3 py-2 last:border-b-0', run.id.startsWith('new-') && 'site-rise')}>
              {run.running ? <WorkingSpinner size={13} /> : <CircleCheck className="size-3.5 text-success" />}
              {open.title}
              <span className="ml-auto text-[11px] text-muted-foreground">{run.when}</span>
              {run.id.startsWith('new-') && (
                <button type="button" aria-label="Open the session" onClick={() => dispatch({ type: 'open-session', id: run.id })} className="cursor-pointer text-muted-foreground hover:text-foreground">
                  <ArrowUpRight className="size-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

const SUGGESTIONS = ['Add dark mode to settings', 'Find out why checkout is slow', 'Write tests for the cart'];

function NewSessionPane({ dispatch }: { dispatch: Dispatch<DemoAction> }) {
  const [agent, setAgent] = useState<AgentId>('claude');
  const start = (prompt: string) => dispatch({ type: 'start-session', agent, prompt });
  return (
    <section className="flex min-w-0 flex-1 flex-col items-center justify-center bg-surface-canvas px-6">
      <h3 className="mb-4 text-lg font-medium tracking-tight">What should we build?</h3>
      <div className="mb-3 flex gap-1.5">
        {AGENTS.map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={id === agent}
            onClick={() => setAgent(id)}
            className={cn(
              'flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 transition-colors',
              id === agent ? 'border-foreground/30 bg-foreground/10' : 'border-border text-muted-foreground hover:text-foreground',
            )}
          >
            <AgentMark agent={id} size={12} />
            {AGENT_NAMES[id]}
          </button>
        ))}
      </div>
      <Composer
        label="First message"
        placeholder={`Tell ${AGENT_NAMES[agent]} what to do`}
        onSend={start}
        className="w-full max-w-lg px-3.5 py-3 text-[13px]"
        controls={
          <span className="flex items-center gap-2.5 px-1 text-[11.5px] text-muted-foreground">
            <span className="flex items-center gap-1"><Folder className="size-3" />storefront</span>
            <span className="flex items-center gap-1"><GitBranch className="size-3" />New worktree<Check className="size-3" /></span>
          </span>
        }
      />
      <div className="mt-3 flex flex-wrap justify-center gap-1.5">
        {SUGGESTIONS.map((text) => (
          <button key={text} type="button" onClick={() => start(text)} className="cursor-pointer rounded-full bg-foreground/[0.05] px-2.5 py-1 text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground">
            {text}
          </button>
        ))}
      </div>
    </section>
  );
}

export function DesktopWindow({ state, dispatch, onPhone, className }: SurfaceProps & { onPhone: () => void; className?: string }) {
  const session = state.sessions.find((s) => s.id === state.activeId) ?? state.sessions[0];
  return (
    <div
      role="region"
      aria-label="Interactive demo of the Vicoa desktop app"
      className={cn('@container flex overflow-hidden rounded-xl border border-black/15 bg-surface-canvas text-left text-xs text-foreground shadow-[0_40px_90px_-30px_rgb(3_8_30/0.75)] dark:border-white/12', className)}
    >
      <Sidebar state={state} dispatch={dispatch} onPhone={onPhone} />
      {state.view === 'chat' && (
        <>
          <ChatPane session={session} state={state} dispatch={dispatch} />
          <SidePanel session={session} state={state} dispatch={dispatch} />
        </>
      )}
      {state.view === 'tasks' && <TasksPane state={state} dispatch={dispatch} />}
      {state.view === 'automations' && <AutomationsPane state={state} dispatch={dispatch} />}
      {state.view === 'new' && <NewSessionPane dispatch={dispatch} />}
    </div>
  );
}
