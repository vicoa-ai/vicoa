'use client';

// The session summary: where a session runs (project, folder, branch,
// computer) and what it is for (the task it works on, the tasks it created,
// the automation behind it), in a card the header's toggle opens at the top
// right. With room beside the chat the card takes a column of its own and
// stays open, remembered across sessions; without, it opens over the chat like
// a menu and closes on a click elsewhere.

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { ReferenceLink } from '@/components/workspace/reference-link';
import useSWR from 'swr';
import { ChevronRight, FolderOpen, GitBranch, Laptop, ListCollapse } from 'lucide-react';
import { SessionAgentIcon } from '@/components/dashboard/agent-type-icon';
import { AutomationIcon } from '@/components/dashboard/automation-icon';

import { NO_PROJECT_LABEL, ProjectIcon, StatusIcon, TaskIdentifier } from '@/components/dashboard/task-ui';
import { formatSidebarTime, getSessionTitle } from '@/components/dashboard/session-display';
import { CLOSED_STATUSES } from '@/components/dashboard/session-grouping';
import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import { rpcGitStatus } from '@/components/files-git-panel/rpc';
import { Collapse } from '@/components/ui/collapse';
import { FlipList } from '@/components/ui/flip-list';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import { RollingNumber } from '@/components/ui/rolling-number';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { NO_DRAG } from '@/lib/app-region';
import type {
  AgentInstanceDetail,
  AgentInstanceResponse,
  AgentProfile,
  BackendApiError,
  MachineSummary,
  ProjectResponse,
  TaskResponse,
} from '@/lib/backend-api';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { machineDisplayName } from '@/lib/machine-display';
import { sessionMessageOf } from '@/lib/session-messages';
import {
  SUMMARY_CARD_WIDTH,
  SUMMARY_COLUMN_EDGE,
  canDockSummary,
  changeTotals,
  compactPath,
} from '@/lib/session-summary';
import { useCollapsePhase } from '@/lib/hooks/use-collapse-phase';
import { useNow } from '@/lib/hooks/use-session-liveness';
import { onLayoutAhead } from '@/lib/layout-motion';
import { awaitsUser, openAndClosedBelow, sessionsStartedBelow, startedBySessionId, withListed } from '@/lib/started-sessions';
import { agentPrincipal, useAgentOfChat } from '@/lib/use-agent-profiles';
import { cn } from '@/lib/utils';
import { rollupOf } from '@/lib/workspace/rollup';

const STORAGE_KEY = 'session-summary-open';

// The task and the tasks a session created change as its agent works, so they
// follow the transcript; a burst of messages costs one refetch, not one each.
const REFETCH_DEBOUNCE_MS = 1500;

const NO_SESSIONS: readonly AgentInstanceResponse[] = [];

export interface SessionSummaryState {
  /** The window has room for the card beside the chat (and nothing covers it). */
  dockable: boolean;
  /** Shown in its own column beside the chat. */
  docked: boolean;
  /** Shown over the chat, opened from the toggle where there is no room. */
  floating: boolean;
  /** Why the docked card last came or went: a click, or the room for it. Null
   *  until it does. */
  change: 'click' | 'room' | null;
  setFloating: (open: boolean) => void;
  toggle: () => void;
}

/**
 * Where the card shows. `column` is the session column (header, chat and
 * composer, without the files panel), measured to decide whether the card
 * fits beside the chat. `allowDock` is false while something else fills the
 * column (the maximized files panel).
 */
export function useSessionSummary(
  column: HTMLElement | null,
  allowDock: boolean,
): SessionSummaryState {
  // Open unless the person closed it; one preference for every session.
  const [preferOpen, setPreferOpen] = useState(true);
  const [room, setRoom] = useState(false);
  const [floating, setFloating] = useState(false);
  const [change, setChange] = useState<SessionSummaryState['change']>(null);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(STORAGE_KEY) === 'closed') setPreferOpen(false);
    } catch {
      // Storage blocked: the default stands.
    }
  }, []);

  useEffect(() => {
    if (!column) return;
    let fitted: boolean | null = null;
    const measure = () => {
      const fits = canDockSummary(column.getBoundingClientRect().width);
      if (fitted !== null && fitted !== fits) setChange('room');
      fitted = fits;
      setRoom(fits);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(column);
    const stopMeasuringAhead = onLayoutAhead(measure);
    return () => {
      observer.disconnect();
      stopMeasuringAhead();
    };
  }, [column]);

  const dockable = room && allowDock;
  // Room came back (window widened, files panel closed): the column takes over
  // from the menu, so the menu must not pop up again when room goes next time.
  useEffect(() => {
    if (dockable) setFloating(false);
  }, [dockable]);

  const toggle = useCallback(() => {
    if (!dockable) {
      setFloating((open) => !open);
      return;
    }
    const next = !preferOpen;
    setPreferOpen(next);
    setChange('click');
    try {
      window.localStorage.setItem(STORAGE_KEY, next ? 'open' : 'closed');
    } catch {
      // Not remembered; it still applies to this page.
    }
  }, [dockable, preferOpen]);

  return {
    dockable,
    docked: dockable && preferOpen,
    floating: !dockable && floating,
    change,
    setFloating,
    toggle,
  };
}

/**
 * The header button. Where the card has a column it shows or hides that
 * column; elsewhere it opens the card as a menu anchored to itself.
 */
export function SessionSummaryToggle({
  state,
  children,
}: {
  state: SessionSummaryState;
  /** The card, for the menu form. */
  children: ReactNode;
}) {
  const shown = state.docked || state.floating;
  return (
    <Popover
      open={state.floating}
      onOpenChange={(open) => (state.dockable ? state.toggle() : state.setFloating(open))}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={shown ? 'Hide session summary' : 'Show session summary'}
          title="Summary"
          className={cn(
            'inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded p-0 hover:bg-muted hover:text-foreground',
            shown ? 'text-foreground' : 'text-muted-foreground',
          )}
        >
          <ListCollapse className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      {/* Portaled, but it opens over the header's bottom edge: in the desktop
          app that strip is a window-drag region, which would swallow clicks
          on the card's top rows. */}
      <PopoverContent
        align="end"
        sideOffset={6}
        style={{ ...NO_DRAG, width: SUMMARY_CARD_WIDTH }}
        className="rounded-xl p-0"
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

/**
 * The docked form: a card at the top right of the chat area, in the column the
 * transcript's lane leaves free (`SUMMARY_CHAT_LANE`). It is laid over the
 * transcript's scroller rather than beside it, so the chat's scrollbar runs
 * down the window's edge instead of between the chat and the card. Only as
 * tall as the card, so a wheel in the empty space under it still scrolls the
 * chat; a very short window scrolls the card rather than cutting it off.
 * Render it inside a positioned box that spans the chat area.
 */
export function SessionSummaryColumn({ state, children }: { state: SessionSummaryState; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  // When the window or a side panel took its room, that is what moves.
  const phase = useCollapsePhase(ref, state.docked, state.change !== 'click');
  if (phase === 'closed') return null;
  return (
    <aside
      ref={ref}
      data-phase={phase}
      data-edge="end"
      aria-label="Session summary"
      className={cn(
        'custom-scrollbar absolute right-0 top-0 z-20 max-h-full overflow-y-auto pb-3 pt-1',
        '[--motion-edge:12px] [--motion-from-opacity:0]',
        state.change === 'click' && 'motion-drawer',
        // Once the side panel that had its room is out of the way.
        state.change === 'room' && 'motion-fade-in [animation-delay:var(--motion-panel-out)] [animation-fill-mode:backwards]',
      )}
      style={{ width: SUMMARY_CARD_WIDTH, marginRight: SUMMARY_COLUMN_EDGE }}
    >
      <div className="rounded-xl border border-border bg-card text-card-foreground shadow-sm">
        {children}
      </div>
    </aside>
  );
}

export function SessionSummaryCard({
  instance,
  project,
  isOwner,
  messageCount,
  agentWorking,
  onShowChanges,
  onOpenedBeside,
}: {
  instance: AgentInstanceDetail;
  /** The project it is filed under, once the project list has it. */
  project: ProjectResponse | null;
  isOwner: boolean;
  /** Grows with the transcript; each settled change refetches the tasks. */
  messageCount: number;
  agentWorking: boolean;
  /** Open the files panel on its changes. */
  onShowChanges?: () => void;
  /** A task or automation row opened beside the chat (inside a workspace)
   *  rather than navigating: the card's menu closes. */
  onOpenedBeside?: () => void;
}) {
  const projectId = instance.project_id ?? null;
  // The branch and computer are read from the owner's machine; someone the
  // session is shared with gets neither (`machine_id` is null for them).
  const machineId = isOwner ? (instance.machine_id ?? null) : null;
  const git = useGitSummary(machineId, instance.project ?? null, agentWorking);
  const machine = useMachineName(machineId);
  const task = useLinkedTask(instance.task_id ?? null, messageCount);
  const created = useCreatedTasks(instance.id, messageCount).filter((t) => t.id !== task?.id);
  const automation = instance.automation ?? null;
  const starter = useStarter(instance);
  const started = useStartedSessions(instance.id);

  const where: ReactNode[] = [];
  if (project || !projectId) {
    where.push(
      <Row key="project" icon={<ProjectIcon project={project} className="size-3.5" />}>
        <span className="truncate">{project ? project.name : NO_PROJECT_LABEL}</span>
      </Row>,
    );
  }
  if (instance.project) {
    where.push(
      <Tooltip key="folder">
        <TooltipTrigger asChild>
          <div>
            <Row icon={<FolderOpen className="h-3.5 w-3.5" />}>
              <span className="truncate">{compactPath(instance.project, instance.home_dir)}</span>
            </Row>
          </div>
        </TooltipTrigger>
        <TooltipContent align="start">
          <p>{instance.project}</p>
        </TooltipContent>
      </Tooltip>,
    );
  }
  if (git) {
    const hasChanges = git.additions > 0 || git.deletions > 0;
    where.push(
      <Row
        key="branch"
        icon={<GitBranch className="h-3.5 w-3.5" />}
        onClick={onShowChanges}
        title={onShowChanges ? 'Show changes' : undefined}
        trailing={
          hasChanges ? (
            <span className="shrink-0 text-xs tabular-nums">
              <span className="text-emerald-600 dark:text-emerald-400"><RollingNumber prefix="+" value={git.additions} /></span>{' '}
              <span className="text-red-600 dark:text-red-400"><RollingNumber prefix="-" value={git.deletions} /></span>
            </span>
          ) : null
        }
      >
        <span className="truncate">{git.branch}</span>
      </Row>,
    );
  }
  if (machine) {
    where.push(
      <Row key="machine" icon={<Laptop className="h-3.5 w-3.5" />}>
        <span className="truncate">{machine}</span>
      </Row>,
    );
  }

  const groups: ReactNode[] = [];
  if (where.length > 0) groups.push(<div key="where">{where}</div>);
  if (task || created.length > 0) {
    groups.push(
      <div key="tasks">
        {task && (
          <>
            <Label>Task</Label>
            <TaskRow task={task} onOpenedBeside={onOpenedBeside} />
          </>
        )}
        {created.length > 0 && (
          <>
            <Tooltip>
              <TooltipTrigger asChild>
                <div className="w-fit">
                  <Label>Created</Label>
                </div>
              </TooltipTrigger>
              <TooltipContent align="start">
                <p>Created in this session</p>
              </TooltipContent>
            </Tooltip>
            {created.map((t) => (
              <TaskRow key={t.id} task={t} onOpenedBeside={onOpenedBeside} />
            ))}
          </>
        )}
      </div>,
    );
  }
  const hasStarted = started.open.length + started.closed.length > 0;
  if (starter || hasStarted) {
    groups.push(
      <div key="sessions">
        {starter && (
          <>
            <Label>Started by</Label>
            <SessionRow {...starter} onOpenedBeside={onOpenedBeside} />
          </>
        )}
        {hasStarted && <StartedSessions key={instance.id} {...started} onOpenedBeside={onOpenedBeside} />}
      </div>,
    );
  }
  if (automation) {
    groups.push(
      <div key="automation">
        <Label>Automation</Label>
        <Tooltip>
          <TooltipTrigger asChild>
            <ReferenceLink
              kind="automation"
              id={automation.id}
              onOpenedBeside={onOpenedBeside}
              className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-foreground/[0.06] dark:hover:bg-foreground/10"
            >
              <AutomationIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{automation.title}</span>
            </ReferenceLink>
          </TooltipTrigger>
          <TooltipContent align="start">
            <p>
              {automation.runs_here ? 'The automation ' : 'Started by the automation '}
              &ldquo;{automation.title}&rdquo;
              {automation.runs_here ? ' runs in this session' : ''}
            </p>
          </TooltipContent>
        </Tooltip>
      </div>,
    );
  }

  return <SummaryGroups groups={groups} />;
}

/** A line between one group and the next. */
export function SummaryGroups({ groups }: { groups: readonly ReactNode[] }) {
  return (
    <TooltipProvider>
      <div className="p-1.5 font-mono text-sm">
        {groups.length === 0 ? (
          <p className="px-2 py-1.5 text-muted-foreground">Nothing to show yet</p>
        ) : (
          groups.map((group, index) => (
            <div key={index} className={index > 0 ? 'mt-1.5 border-t border-border/60 pt-1.5' : undefined}>
              {group}
            </div>
          ))
        )}
      </div>
    </TooltipProvider>
  );
}

export function Label({ children }: { children: ReactNode }) {
  return <div className="px-2 pb-0.5 pt-1 text-[0.8rem] font-normal text-muted-foreground">{children}</div>;
}

export function Row({
  icon,
  children,
  trailing,
  onClick,
  title,
}: {
  icon: ReactNode;
  children: ReactNode;
  trailing?: ReactNode;
  onClick?: () => void;
  title?: string;
}) {
  const body = (
    <>
      <span className="flex shrink-0 items-center text-muted-foreground">{icon}</span>
      <span className="flex min-w-0 flex-1 items-center">{children}</span>
      {trailing}
    </>
  );
  const shell = 'flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left';
  if (onClick) {
    return (
      <button type="button" onClick={onClick} title={title} className={cn(shell, 'cursor-pointer hover:bg-foreground/[0.06] dark:hover:bg-foreground/10')}>
        {body}
      </button>
    );
  }
  return <div className={cn(shell, 'cursor-default')}>{body}</div>;
}

export function TaskRow({
  task,
  trailing,
  onOpenedBeside,
}: {
  task: TaskResponse;
  trailing?: ReactNode;
  onOpenedBeside?: () => void;
}) {
  return (
    <ReferenceLink
      kind="task"
      id={task.id}
      onOpenedBeside={onOpenedBeside}
      title={task.title}
      className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-foreground/[0.06] dark:hover:bg-foreground/10"
    >
      <StatusIcon status={task.status} className="h-3.5 w-3.5 shrink-0" />
      <TaskIdentifier task={task} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">{task.title}</span>
      {trailing}
    </ReferenceLink>
  );
}

export function SessionRow({
  id,
  title,
  agentTypeName,
  status,
  chatOf = null,
  trailing,
  onOpenedBeside,
}: {
  id: string;
  title: string;
  agentTypeName: string | null;
  status: string | null;
  /** The agent whose standing chat it is, which is then who the row shows. */
  chatOf?: AgentProfile | null;
  trailing?: ReactNode;
  onOpenedBeside?: () => void;
}) {
  return (
    <ReferenceLink
      kind="session"
      id={id}
      onOpenedBeside={onOpenedBeside}
      title={title}
      className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-foreground/[0.06] dark:hover:bg-foreground/10"
    >
      {chatOf ? (
        <PrincipalAvatar principal={agentPrincipal(chatOf)} size="xs" className="-mx-px" />
      ) : (
        <SessionAgentIcon agentTypeName={agentTypeName} status={status ?? ''} size={14} />
      )}
      <span
        className={cn('min-w-0 flex-1 truncate', status && CLOSED_STATUSES.has(status) && 'text-muted-foreground')}
      >
        {title}
      </span>
      {trailing}
    </ReferenceLink>
  );
}

/** What a started session is up to: working, waiting for the user, or when it
 *  last did something. */
export function SessionStanding({ session, now }: { session: AgentInstanceResponse; now: number }) {
  return (
    <span className="flex shrink-0 items-center text-[11px] text-muted-foreground">
      {rollupOf([session], now).working ? (
        <span className="flex" aria-label="Working" title="Working">
          <WorkingSpinner />
        </span>
      ) : awaitsUser(session) ? (
        <span className="size-2 rounded-full bg-sky-400" aria-label="Awaiting input" title="Awaiting input" />
      ) : (
        formatSidebarTime(session)
      )}
    </span>
  );
}

export const OPEN_SHOWN = 6;
const FOLD_CLOSED_ABOVE = 3;

function StartedSessions({
  open,
  closed,
  loaded,
  onOpenedBeside,
}: {
  open: AgentInstanceResponse[];
  closed: AgentInstanceResponse[];
  loaded: boolean;
  onOpenedBeside?: () => void;
}) {
  const now = useNow();
  const listRef = useRef<HTMLDivElement>(null);
  const [showAll, setShowAll] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  // Still false while the first answer is drawn, which is not to be animated.
  const wasLoaded = useRef(false);
  useEffect(() => {
    wasLoaded.current = loaded;
  }, [loaded]);
  const row = (session: AgentInstanceResponse) => (
    <div key={session.id} data-flip={session.id}>
      <SessionRow
        id={session.id}
        title={getSessionTitle(session)}
        agentTypeName={session.agent_type_name ?? null}
        status={session.status}
        onOpenedBeside={onOpenedBeside}
        trailing={<SessionStanding session={session} now={now} />}
      />
    </div>
  );
  const rest = open.slice(OPEN_SHOWN);
  const folds = closed.length > FOLD_CLOSED_ABOVE;
  return (
    <FlipList
      listRef={listRef}
      order={[...open, ...closed].map((session) => session.id).join()}
      when={() => wasLoaded.current}
    >
      <div ref={listRef}>
        <Tooltip>
          <TooltipTrigger asChild>
            <div className="w-fit">
              <Label>Sessions</Label>
            </div>
          </TooltipTrigger>
          <TooltipContent align="start">
            <p>Started by this session</p>
          </TooltipContent>
        </Tooltip>
        {open.slice(0, OPEN_SHOWN).map(row)}
        <Collapse open={showAll}>{() => rest.map(row)}</Collapse>
        {rest.length > 0 && !showAll && (
          <button
            type="button"
            onClick={() => setShowAll(true)}
            className="w-full cursor-pointer rounded-md px-2 py-1 text-left text-xs text-muted-foreground hover:bg-foreground/[0.06] dark:hover:bg-foreground/10"
          >
            Show {rest.length} more
          </button>
        )}
        {folds && (
          <button
            type="button"
            aria-expanded={showClosed}
            onClick={() => setShowClosed((shown) => !shown)}
            className="flex w-full cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-left text-xs text-muted-foreground hover:bg-foreground/[0.06] dark:hover:bg-foreground/10"
          >
            {closed.length} archived
            <ChevronRight className={cn('size-3 transition-transform', showClosed && 'rotate-90')} />
          </button>
        )}
        {closed.length > 0 && <Collapse open={!folds || showClosed}>{() => closed.map(row)}</Collapse>}
      </div>
    </FlipList>
  );
}

/** The folder's branch and its uncommitted line counts, over the machine's git-status RPC. */
function useGitSummary(
  machineId: string | null,
  cwd: string | null,
  agentWorking: boolean,
): { branch: string; additions: number; deletions: number } | null {
  const [summary, setSummary] = useState<{ branch: string; additions: number; deletions: number } | null>(
    null,
  );

  useEffect(() => {
    setSummary(null);
  }, [machineId, cwd]);

  useEffect(() => {
    if (!machineId || !cwd) return;
    let cancelled = false;
    const load = () => {
      rpcGitStatus(machineId, cwd)
        .then((status) => {
          if (cancelled) return;
          // Not a repository, or a detached HEAD: no branch to name.
          setSummary(status.branch ? { branch: status.branch, ...changeTotals(status) } : null);
        })
        .catch(() => {
          if (!cancelled) setSummary(null);
        });
    };
    load();
    // A terminal checkout can change the branch underneath us.
    const onVisibility = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
    };
    // `agentWorking` going false is the end of a turn, when the counts move.
  }, [machineId, cwd, agentWorking]);

  return summary;
}

/** The sidebar may not hold the starter; its title then comes from what it
 *  sent. */
function useStarter(
  instance: AgentInstanceDetail,
): Pick<ComponentProps<typeof SessionRow>, 'id' | 'title' | 'agentTypeName' | 'status' | 'chatOf'> | null {
  const { recentInstances } = useAgentDashboard();
  const id = startedBySessionId(instance);
  const chatOf = useAgentOfChat(id);
  if (!id) return null;
  if (chatOf) return { id, title: chatOf.name, agentTypeName: null, status: null, chatOf };
  const listed = recentInstances.find((session) => session.id === id);
  if (listed) {
    return { id, title: getSessionTitle(listed), agentTypeName: listed.agent_type_name ?? null, status: listed.status };
  }
  const sent = instance.messages.map(sessionMessageOf).find((message) => message?.fromSessionId === id);
  return {
    id,
    title: sent?.title ?? 'Another session',
    agentTypeName: sent?.agentTypeName ?? null,
    status: null,
  };
}

/** The dashboard only loads open sessions, so the closed ones are asked for. */
export function useStartedSessions(id: string | null): ReturnType<typeof openAndClosedBelow> & { loaded: boolean } {
  const { api, recentInstances } = useAgentDashboard();
  const { data, mutate } = useSWR(
    api && id ? { list: 'session-summary:started', id } : null,
    ({ id: starterId }) =>
      api!.listAllAgentInstancesPage({ startedBelow: starterId, limit: 100 }).then((page) => page.items),
    { shouldRetryOnError: false },
  );
  const listed = useMemo(() => (id ? sessionsStartedBelow(id, recentInstances) : []), [id, recentInstances]);
  const started = useMemo(
    () => (id ? openAndClosedBelow(id, withListed(data ?? NO_SESSIONS, listed)) : { open: [], closed: [] }),
    [id, data, listed],
  );
  const states = listed.map((session) => `${session.id} ${CLOSED_STATUSES.has(session.status)}`).join();
  const seen = useRef({ id, states });
  useEffect(() => {
    const changed = seen.current.id === id && seen.current.states !== states;
    seen.current = { id, states };
    if (!changed) return;
    // One that closes is gone from the list a moment later, and known only from
    // here. The server may not have it yet, so it is asked after a while.
    void mutate((stored) => withListed(stored ?? NO_SESSIONS, listed), { revalidate: false });
    const timer = window.setTimeout(() => void mutate(), REFETCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [id, states, mutate]); // eslint-disable-line react-hooks/exhaustive-deps -- `states` says when `listed` matters
  return { ...started, loaded: data !== undefined };
}

export function useMachineName(machineId: string | null): string | null {
  const { api } = useAgentDashboard();
  const { data } = useSWR<MachineSummary[]>(
    machineId && api ? 'session-summary:machines' : null,
    () => api!.listMachines(),
    { shouldRetryOnError: false, revalidateOnFocus: false },
  );
  const machine = data?.find((m) => m.machine_id === machineId);
  return machine ? machineDisplayName(machine) : null;
}

/** The task this session works on, as the viewer may see it (none when they can't). */
function useLinkedTask(taskId: string | null, messageCount: number): TaskResponse | null {
  const { api } = useAgentDashboard();
  const [task, setTask] = useState<TaskResponse | null>(null);
  // The task last fetched: the first fetch of a task goes at once, later ones
  // wait for the transcript to settle.
  const fetchedFor = useRef<string | null>(null);

  useEffect(() => {
    setTask(null);
  }, [taskId]);

  useEffect(() => {
    if (!api || !taskId) return;
    let cancelled = false;
    const load = () => {
      api
        .getTask(taskId)
        .then((row) => {
          if (cancelled) return;
          fetchedFor.current = taskId;
          setTask(row);
        })
        .catch((err: unknown) => {
          // Gone, or not the viewer's to see: nothing to show. Anything else
          // (offline, a 500) keeps the last answer.
          const status = (err as Partial<BackendApiError>).status;
          if (!cancelled && (status === 403 || status === 404)) setTask(null);
        });
    };
    const delay = fetchedFor.current === taskId ? REFETCH_DEBOUNCE_MS : 0;
    const timer = window.setTimeout(load, delay);
    window.addEventListener('focus', load);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener('focus', load);
    };
  }, [api, taskId, messageCount]);

  return task;
}

/**
 * The tasks a session created (`vicoa task create` run inside it), filtered
 * by the server through the same task lens as the board.
 */
function useCreatedTasks(instanceId: string, messageCount: number): TaskResponse[] {
  const { api } = useAgentDashboard();
  const [tasks, setTasks] = useState<TaskResponse[]>([]);
  const fetchedFor = useRef<string | null>(null);

  useEffect(() => {
    setTasks([]);
  }, [instanceId]);

  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    const load = () => {
      api
        .listTasks({ createdInInstanceId: instanceId })
        .then((rows) => {
          if (cancelled) return;
          fetchedFor.current = instanceId;
          setTasks(rows);
        })
        // Provenance is a nicety: a failed fetch keeps the last list.
        .catch(() => {});
    };
    const delay = fetchedFor.current === instanceId ? REFETCH_DEBOUNCE_MS : 0;
    const timer = window.setTimeout(load, delay);
    window.addEventListener('focus', load);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener('focus', load);
    };
  }, [api, instanceId, messageCount]);

  return tasks;
}
