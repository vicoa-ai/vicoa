'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { Columns3, ExternalLink, List, Loader2, RefreshCw } from 'lucide-react';
import { StartSessionDialog } from '@/app/dashboard/tasks/start-session-dialog';
import { TaskBoard } from '@/app/dashboard/tasks/task-board';
import { TaskList } from '@/app/dashboard/tasks/task-list';
import {
  DEFAULT_TASK_PROPERTIES,
  DEFAULT_TASK_SORT,
  DEFAULT_TASK_SORT_DIRECTION,
  compareTasks,
} from '@/app/dashboard/tasks/task-views';
import { TipButton } from '@/components/files-git-panel/panel-parts';
import { PANEL_BG } from '@/components/files-git-panel/styles';
import { ProjectIcon, projectLabel } from '@/components/dashboard/task-ui';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { TooltipProvider } from '@/components/ui/tooltip';
import {
  projectRoleAtLeast,
  refusalReason,
  type TaskResponse,
  type TaskStatus,
  type UpdateTaskRequest,
} from '@/lib/backend-api';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { toast } from '@/lib/toast';
import { useProjects } from '@/lib/use-projects';
import { cn } from '@/lib/utils';
import { openNewChat } from '@/lib/workspace/layout';
import { ToolRow, useOpenFromTool } from './tab-bodies';
import { useWorkspaceSession } from './use-workspace-session';
import { useGroupId, useWorkspace } from './workspace-context';

type TasksView = 'board' | 'list';
const VIEW_KEY = 'vicoa.workspace-tasks-view';

/** A list by default: a side panel is usually too narrow for the board's
 * columns. */
function readView(): TasksView {
  try {
    return window.localStorage.getItem(VIEW_KEY) === 'board' ? 'board' : 'list';
  } catch {
    return 'list'; // Storage blocked: the default.
  }
}

function writeView(view: TasksView): void {
  try {
    window.localStorage.setItem(VIEW_KEY, view);
  } catch {
    // Storage blocked: the choice just isn't remembered.
  }
}

/**
 * The project's tasks, as the Tasks page shows them (a list or a board by
 * status), for the project this workspace's session belongs to; every task
 * when it has none. A task opens as a tab beside the board, and "Start
 * session" opens a new chat here with the task picked. Filters, saved views
 * and creating tasks stay on the Tasks page, one click away.
 */
export function TasksTabBody() {
  const ws = useWorkspace();
  const groupId = useGroupId();
  const openFromTool = useOpenFromTool();
  const { api } = useAgentDashboard();
  const session = useWorkspaceSession();
  const projectId = session?.project_id ?? null;
  const projects = useProjects().projects ?? [];
  const project = projectId ? (projects.find((p) => p.id === projectId) ?? null) : null;

  const [view, setView] = useState<TasksView>('list');
  useEffect(() => setView(readView()), []);
  const [collapsed, setCollapsed] = useState<Set<TaskStatus>>(() => new Set());
  const [deleting, setDeleting] = useState<TaskResponse | null>(null);
  // "Start session" on a task with sub-tasks asks which ride along first.
  const [starting, setStarting] = useState<{ task: TaskResponse; subtasks: TaskResponse[] } | null>(null);

  const { data, error, isLoading, isValidating, mutate } = useSWR(
    api ? ['workspace-tasks', projectId ?? ''] : null,
    () => api?.listTasks(projectId ? { projectId } : {}) ?? [],
    { revalidateOnFocus: true },
  );
  const tasks = useMemo(
    () => [...(data ?? [])].sort((a, b) => compareTasks(a, b, DEFAULT_TASK_SORT, DEFAULT_TASK_SORT_DIRECTION)),
    [data],
  );
  const tasksById = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  const childProgress = useMemo(() => {
    const map = new Map<string, { done: number; total: number }>();
    for (const task of tasks) {
      if (!task.parent_task_id) continue;
      const entry = map.get(task.parent_task_id) ?? { done: 0, total: 0 };
      entry.total += 1;
      if (task.status === 'done') entry.done += 1;
      map.set(task.parent_task_id, entry);
    }
    return map;
  }, [tasks]);
  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const canEdit = useCallback(
    (task: TaskResponse) =>
      task.project_id === null || projectRoleAtLeast(projectById.get(task.project_id)?.role, 'editor'),
    [projectById],
  );

  // A move between columns shows at once; the server's row replaces it.
  const patch = useCallback(
    (taskId: string, change: UpdateTaskRequest) => {
      if (!api) return;
      const now = new Date().toISOString();
      const moved = (t: TaskResponse): TaskResponse => ({
        ...t,
        status: change.status ?? t.status,
        position: change.position ?? t.position,
        updated_at: now,
      });
      void mutate(
        async (current) => {
          const updated = await api.updateTask(taskId, change);
          return (current ?? []).map((t) => (t.id === taskId ? updated : t));
        },
        {
          optimisticData: (current) => (current ?? []).map((t) => (t.id === taskId ? moved(t) : t)),
          rollbackOnError: true,
          revalidate: false,
        },
      ).catch((err: unknown) => {
        toast.error("Couldn't update the task", { description: refusalReason(err) });
      });
    },
    [api, mutate],
  );

  const remove = useCallback(
    (task: TaskResponse) => {
      if (!api) return;
      void mutate(
        async (current) => {
          await api.deleteTask(task.id);
          return (current ?? []).filter((t) => t.id !== task.id);
        },
        {
          optimisticData: (current) => (current ?? []).filter((t) => t.id !== task.id),
          rollbackOnError: true,
          revalidate: false,
        },
      ).catch((err: unknown) => {
        toast.error("Couldn't delete the task", { description: refusalReason(err) });
      });
    },
    [api, mutate],
  );

  const openTask = useCallback((task: TaskResponse) => openFromTool({ kind: 'task', taskId: task.id }), [openFromTool]);
  const openChatFor = useCallback(
    (taskId: string, subtaskIds: string[]) => ws.update((l) => openNewChat(l, groupId, { taskId, subtaskIds })),
    [ws, groupId],
  );
  const startSession = useCallback(
    (task: TaskResponse) => {
      const children = tasks.filter((t) => t.parent_task_id === task.id);
      if (children.length === 0) openChatFor(task.id, []);
      else setStarting({ task, subtasks: children });
    },
    [tasks, openChatFor],
  );
  const toggleSection = useCallback((status: TaskStatus) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(status)) next.delete(status);
      else next.add(status);
      return next;
    });
  }, []);
  const pickView = (next: TasksView) => {
    setView(next);
    writeView(next);
  };

  const pageHref = projectId ? `/dashboard/tasks?project=${encodeURIComponent(projectId)}` : '/dashboard/tasks';
  const openCount = tasks.filter((t) => t.status !== 'done' && t.status !== 'cancelled').length;

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-full min-h-0 flex-col" style={{ backgroundColor: PANEL_BG }}>
        <ToolRow>
          <div className="ml-1 flex min-w-0 flex-1 items-center gap-1.5 font-mono text-xs text-muted-foreground">
            {project && <ProjectIcon project={project} className="size-3.5 shrink-0" />}
            <span className="truncate text-foreground">{project ? projectLabel(project) : 'All tasks'}</span>
            {data && <span className="shrink-0">{openCount} open</span>}
          </div>
          <TipButton label="Board" active={view === 'board'} onClick={() => pickView('board')}>
            <Columns3 className="h-4 w-4" />
          </TipButton>
          <TipButton label="List" active={view === 'list'} onClick={() => pickView('list')}>
            <List className="h-4 w-4" />
          </TipButton>
          <TipButton label="Refresh" onClick={() => void mutate()}>
            <RefreshCw className={cn('h-4 w-4', isValidating && 'animate-spin')} />
          </TipButton>
          <Link
            href={pageHref}
            title="Open the Tasks page"
            aria-label="Open the Tasks page"
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <ExternalLink className="h-4 w-4" />
          </Link>
        </ToolRow>
        {error && !data ? (
          <div className="flex flex-1 items-center justify-center font-mono text-sm text-muted-foreground">
            Couldn&apos;t load tasks
          </div>
        ) : isLoading && !data ? (
          <div className="flex flex-1 items-center justify-center">
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          </div>
        ) : tasks.length === 0 ? (
          <div className="flex flex-1 items-center justify-center font-mono text-sm text-muted-foreground">
            {project ? 'No tasks in this project' : 'No tasks yet'}
          </div>
        ) : view === 'board' ? (
          <div className="custom-scrollbar min-h-0 flex-1 overflow-auto p-3">
            <TaskBoard
              tasks={tasks}
              projects={projects}
              parentById={tasksById}
              childProgressMap={childProgress}
              display={DEFAULT_TASK_PROPERTIES}
              onEdit={openTask}
              onPatch={patch}
              onDelete={setDeleting}
              onStartSession={startSession}
              canEdit={canEdit}
            />
          </div>
        ) : (
          <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto p-2 pt-1">
            <TaskList
              tasks={tasks}
              projects={projects}
              parentById={tasksById}
              childProgressMap={childProgress}
              display={DEFAULT_TASK_PROPERTIES}
              collapsed={collapsed}
              onToggle={toggleSection}
              onEdit={openTask}
              onPatch={patch}
              onDelete={setDeleting}
              onStartSession={startSession}
              canEdit={canEdit}
            />
          </div>
        )}
      </div>
      <StartSessionDialog
        open={starting !== null}
        parentTask={starting?.task ?? null}
        subtasks={starting?.subtasks ?? []}
        onClose={() => setStarting(null)}
        onConfirm={(ids) => {
          if (starting) openChatFor(starting.task.id, ids);
          setStarting(null);
        }}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title="Delete task"
        description="Are you sure you want to delete this task? This action cannot be undone."
        preview={deleting && <div className="font-medium">{deleting.title}</div>}
        onConfirm={() => {
          if (deleting) remove(deleting);
        }}
      />
    </TooltipProvider>
  );
}
