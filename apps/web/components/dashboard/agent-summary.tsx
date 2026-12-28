'use client';

import { useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, FolderOpen, Laptop } from 'lucide-react';

import { shortSchedule } from '@/app/dashboard/automation/lib/frequency';
import { AutomationIcon } from '@/components/dashboard/automation-icon';
import { formatSidebarTime, getSessionTitle } from '@/components/dashboard/session-display';
import {
  Label,
  OPEN_SHOWN,
  Row,
  SessionRow,
  SessionStanding,
  SummaryGroups,
  TaskRow,
  useMachineName,
  useStartedSessions,
} from '@/components/dashboard/session-summary';
import { Collapse } from '@/components/ui/collapse';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { FlipList } from '@/components/ui/flip-list';
import { ReferenceLink } from '@/components/workspace/reference-link';
import { placeUnderAgent, splitAgentSessions } from '@/lib/agent-sidebar';
import { standingTasks, type TaskStanding } from '@/lib/agent-tasks';
import type { AgentInstanceResponse, AgentProfile, MachineSummary } from '@/lib/backend-api';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { useCurrentUserId } from '@/lib/hooks/use-current-user-id';
import { useNow } from '@/lib/hooks/use-session-liveness';
import { machineDisplayName } from '@/lib/machine-display';
import { asksUser } from '@/lib/started-sessions';
import { useAgentSchedule } from '@/lib/use-agent-schedule';
import { useAgentTasks } from '@/lib/use-agent-tasks';
import { useProjects } from '@/lib/use-projects';
import { cn } from '@/lib/utils';

const CLOSED_SHOWN = 3;
const TASKS_SHOWN = 5;

const STANDING_LABEL: Record<TaskStanding, string> = {
  waiting: 'Waiting on you',
  in_progress: 'In progress',
};

/** What an agent has going on, in the place of its chat's session summary. */
export function AgentSummaryCard({
  profile,
  machineId,
  machines,
  onPickMachine,
  messageCount = 0,
  onShowSessions,
  onOpenedBeside,
}: {
  profile: AgentProfile;
  machineId: string | null;
  /** To choose from, before the chat has a computer of its own. */
  machines?: readonly MachineSummary[];
  onPickMachine?: (machineId: string) => void;
  /** Grows with the chat, where the agent may have set up an automation or got a task. */
  messageCount?: number;
  onShowSessions?: () => void;
  onOpenedBeside?: () => void;
}) {
  const { api, recentInstances } = useAgentDashboard();
  const viewerId = useCurrentUserId(api);
  const now = useNow();
  const open = useMemo(
    () => splitAgentSessions(recentInstances, [profile]).agents[0].sessions,
    [recentInstances, profile],
  );
  const { closed } = useStartedSessions(profile.chat_session_id ?? null);
  const schedule = useAgentSchedule(profile, messageCount).schedule.filter(({ enabled }) => enabled);
  const { tasks } = useAgentTasks(profile.id, messageCount);
  const standing = useMemo(() => standingTasks(tasks, viewerId), [tasks, viewerId]);
  const machineName = useMachineName(machineId);

  const waiting = open.filter(asksUser);
  const others = open.filter((session) => !asksUser(session));

  const groups: ReactNode[] = [];
  if (standing.length > 0) {
    groups.push(<Tasks key="tasks" rows={standing} onOpenedBeside={onOpenedBeside} />);
  }
  if (waiting.length > 0) {
    groups.push(<Waiting key="waiting" sessions={waiting} onOpenedBeside={onOpenedBeside} />);
  }
  if (others.length + closed.length > 0) {
    groups.push(
      <Sessions
        key="sessions"
        open={others.slice(0, OPEN_SHOWN)}
        closed={closed.slice(-CLOSED_SHOWN).reverse()}
        now={now}
        onShowAll={onShowSessions}
        onOpenedBeside={onOpenedBeside}
      />,
    );
  }
  if (schedule.length > 0) {
    groups.push(
      <div key="schedule">
        <Label>Schedule</Label>
        {schedule.map((automation) => (
          <ReferenceLink
            key={automation.id}
            kind="automation"
            id={automation.id}
            onOpenedBeside={onOpenedBeside}
            title={automation.title}
            className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-foreground/[0.06] dark:hover:bg-foreground/10"
          >
            <AutomationIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{automation.title}</span>
            <Aside>{shortSchedule(automation)}</Aside>
          </ReferenceLink>
        ))}
      </div>,
    );
  }
  const computer =
    machines && onPickMachine && machines.length > 1 ? (
      <ComputerPicker machines={machines} machineId={machineId} onPick={onPickMachine} />
    ) : (
      machineName && (
        <Row icon={<Laptop className="h-3.5 w-3.5" />}>
          <span className="truncate">{machineName}</span>
        </Row>
      )
    );
  if (computer || profile.home) {
    groups.push(
      <div key="where">
        {computer}
        {profile.home && (
          <Row icon={<FolderOpen className="h-3.5 w-3.5" />}>
            <span className="truncate">{profile.home}</span>
          </Row>
        )}
      </div>,
    );
  }
  return <SummaryGroups groups={groups} />;
}

function Aside({ className, children }: { className?: string; children: ReactNode }) {
  return <span className={cn('shrink-0 text-[11px] tabular-nums text-muted-foreground', className)}>{children}</span>;
}

function Tasks({
  rows,
  onOpenedBeside,
}: {
  rows: ReturnType<typeof standingTasks>;
  onOpenedBeside?: () => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const [showsAll, setShowsAll] = useState(false);
  const row = ({ task, standing }: (typeof rows)[number]) => (
    <div key={task.id} data-flip={task.id}>
      <TaskRow
        task={task}
        onOpenedBeside={onOpenedBeside}
        trailing={<Aside className={standing === 'waiting' ? 'text-primary' : undefined}>{STANDING_LABEL[standing]}</Aside>}
      />
    </div>
  );
  const rest = rows.slice(TASKS_SHOWN);
  return (
    <FlipList listRef={listRef} order={rows.map(({ task }) => task.id).join()}>
      <div ref={listRef}>
        <Label>Tasks</Label>
        {rows.slice(0, TASKS_SHOWN).map(row)}
        <Collapse open={showsAll}>{() => rest.map(row)}</Collapse>
        {rest.length > 0 && !showsAll && (
          <button
            type="button"
            onClick={() => setShowsAll(true)}
            className="w-full cursor-pointer rounded-md px-2 py-1 text-left text-xs text-muted-foreground hover:bg-foreground/[0.06] dark:hover:bg-foreground/10"
          >
            Show {rest.length} more
          </button>
        )}
      </div>
    </FlipList>
  );
}

function Waiting({
  sessions,
  onOpenedBeside,
}: {
  sessions: readonly AgentInstanceResponse[];
  onOpenedBeside?: () => void;
}) {
  return (
    <div>
      <Label>Waiting on you</Label>
      {sessions.map((session) => {
        const title = getSessionTitle(session);
        return (
          <ReferenceLink
            key={session.id}
            kind="session"
            id={session.id}
            onOpenedBeside={onOpenedBeside}
            title={title}
            className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-foreground/[0.06] dark:hover:bg-foreground/10"
          >
            <span className="flex w-3.5 shrink-0 justify-center">
              <span className="size-2 rounded-full bg-sky-400" />
            </span>
            <span className="min-w-0 flex-1 truncate">{title}</span>
            <Aside>{formatSidebarTime(session)}</Aside>
          </ReferenceLink>
        );
      })}
    </div>
  );
}

function Sessions({
  open,
  closed,
  now,
  onShowAll,
  onOpenedBeside,
}: {
  open: readonly AgentInstanceResponse[];
  closed: readonly AgentInstanceResponse[];
  now: number;
  onShowAll?: () => void;
  onOpenedBeside?: () => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const { projects } = useProjects();
  const byId = useMemo(() => new Map(projects?.map((project) => [project.id, project])), [projects]);
  const shown = [...open, ...closed];
  return (
    <FlipList listRef={listRef} order={shown.map((session) => session.id).join()}>
      <div ref={listRef}>
        <Label>Sessions</Label>
        {shown.map((session) => {
          const place = placeUnderAgent(session, byId);
          return (
            <div key={session.id} data-flip={session.id}>
              <SessionRow
                id={session.id}
                title={getSessionTitle(session)}
                agentTypeName={session.agent_type_name ?? null}
                status={session.status}
                onOpenedBeside={onOpenedBeside}
                trailing={
                  <>
                    {place && <span className="max-w-20 shrink-0 truncate text-[11px] text-muted-foreground">{place}</span>}
                    <SessionStanding session={session} now={now} />
                  </>
                }
              />
            </div>
          );
        })}
        {onShowAll && (
          <button
            type="button"
            onClick={() => {
              onShowAll();
              onOpenedBeside?.();
            }}
            className="w-full cursor-pointer rounded-md px-2 py-1 text-left text-xs text-muted-foreground hover:bg-foreground/[0.06] dark:hover:bg-foreground/10"
          >
            History
          </button>
        )}
      </div>
    </FlipList>
  );
}

function ComputerPicker({
  machines,
  machineId,
  onPick,
}: {
  machines: readonly MachineSummary[];
  machineId: string | null;
  onPick: (machineId: string) => void;
}) {
  const picked = machines.find((machine) => machine.machine_id === machineId);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title="Computer"
          className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-foreground/[0.06] dark:hover:bg-foreground/10"
        >
          <Laptop className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate">{picked ? machineDisplayName(picked) : 'Choose a computer'}</span>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="font-mono">
        <DropdownMenuRadioGroup value={machineId ?? ''} onValueChange={onPick}>
          {machines.map((machine) => (
            <DropdownMenuRadioItem key={machine.machine_id} value={machine.machine_id} className="cursor-pointer text-xs">
              {machineDisplayName(machine)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
