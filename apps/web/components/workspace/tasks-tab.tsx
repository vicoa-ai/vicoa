'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { Check, ExternalLink, Folders, Loader2, Plus } from 'lucide-react';
import { StartSessionDialog } from '@/app/dashboard/tasks/start-session-dialog';
import { TaskBoard } from '@/app/dashboard/tasks/task-board';
import { newTaskRequest } from '@/app/dashboard/tasks/task-create';
import { TaskDialog, type TaskFormValues } from '@/app/dashboard/tasks/task-dialog';
import { TaskDisplayMenu } from '@/app/dashboard/tasks/task-display-menu';
import { hasActiveFilters, TaskFilterMenu, type TaskFilterState } from '@/app/dashboard/tasks/task-filter-menu';
import { TaskList } from '@/app/dashboard/tasks/task-list';
import { TaskViewModeMenu } from '@/app/dashboard/tasks/task-view-mode-menu';
import {
  DEFAULT_TASK_PROPERTIES,
  activeAssigneeFilter,
  activeLabelFilter,
  activeRelationFilter,
  compareTasks,
  defaultView,
  labelFilterOptions,
  normalizeView,
  taskMatchesAssignee,
  taskMatchesLabels,
  taskMatchesRelation,
  type TaskView,
} from '@/app/dashboard/tasks/task-views';
import { PANEL_BG } from '@/components/files-git-panel/styles';
import { inlineLabelColor, ProjectIcon, projectLabel } from '@/components/dashboard/task-ui';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useChanged } from '@/lib/hooks/use-changed';
import { cn } from '@/lib/utils';
import { useRevealClass } from '@/lib/hooks/use-reveal-class';
import {
  projectRoleAtLeast,
  refusalReason,
  type ProjectResponse,
  type TaskLabelResponse,
  type TaskResponse,
  type TaskStatus,
  type UpdateTaskRequest,
} from '@/lib/backend-api';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { getPref, setPref } from '@/lib/desktop-prefs';
import { useCurrentUserId, useCurrentUserPrincipal } from '@/lib/hooks/use-current-user-id';
import { notifyOnboardingProgress } from '@/lib/onboarding-progress';
import { toast } from '@/lib/toast';
import { useAgentProfiles } from '@/lib/use-agent-profiles';
import { useProjects } from '@/lib/use-projects';
import { ToolRow, useOpenFromTool } from './tab-bodies';
import { useGroupId, useWorkspace } from './workspace-context';

/** The tab's one view, kept like a Tasks page view but apart from them. */
const VIEW_PREF = 'workspace:tasksView';

/** A list (a side panel is usually too narrow for the board's columns) without
 *  the project chip, since the tab opens on one project. */
function defaultTabView(): TaskView {
  return { ...defaultView(), mode: 'list', properties: { ...DEFAULT_TASK_PROPERTIES, project: false } };
}

function loadTabView(): TaskView {
  return normalizeView(getPref<Partial<TaskView>>(VIEW_PREF)) ?? defaultTabView();
}

/** One project or every one, the tab's single pick; the Tasks page's
 *  project menu ticks several. */
function TasksTabProjectMenu({
  projects,
  project,
  onSelect,
}: {
  projects: ProjectResponse[];
  project: ProjectResponse | null;
  onSelect: (projectId: string | null) => void;
}) {
  const label = project ? projectLabel(project) : 'All projects';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="subtle" size="sm" className="h-7 min-w-0 gap-1.5 text-xs" title={label}>
          {project ? (
            <ProjectIcon project={project} className="size-3.5 shrink-0" />
          ) : (
            <Folders className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="max-w-40 truncate">{label}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56 text-xs">
        <DropdownMenuItem className="cursor-pointer text-xs" onSelect={() => onSelect(null)}>
          <Folders className="size-3.5 text-muted-foreground" />
          All projects
          {!project && <Check className="ml-auto h-3 w-3" />}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {projects.map((p) => (
          <DropdownMenuItem key={p.id} className="cursor-pointer text-xs" onSelect={() => onSelect(p.id)}>
            <ProjectIcon project={p} className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate">{projectLabel(p)}</span>
            {project?.id === p.id && <Check className="ml-auto h-3 w-3 shrink-0" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The Tasks page's list or board, opening on the workspace's project (every
 * task when it has none). Saved views stay on the Tasks page, one click away.
 */
export function TasksTabBody() {
  const ws = useWorkspace();
  const groupId = useGroupId();
  const openFromTool = useOpenFromTool();
  const { api } = useAgentDashboard();
  const [picked, setPicked] = useState<{ workspaceProjectId: string | null; projectId: string | null } | null>(
    null,
  );
  const projectId = picked && picked.workspaceProjectId === ws.projectId ? picked.projectId : ws.projectId;
  const pickProject = useCallback(
    (id: string | null) => setPicked({ workspaceProjectId: ws.projectId, projectId: id }),
    [ws.projectId],
  );
  const projects = useProjects().projects ?? [];
  const project = projectId ? (projects.find((p) => p.id === projectId) ?? null) : null;
  const pickableProjects = projects.filter((p) => !p.is_archived || p.id === projectId);

  const [view, setView] = useState<TaskView>(defaultTabView);
  useEffect(() => setView(loadTabView()), []);
  const updateView = useCallback((patch: Partial<Omit<TaskView, 'id'>>) => {
    setView((prev) => {
      const next = { ...prev, ...patch };
      setPref(VIEW_PREF, next);
      return next;
    });
  }, []);
  const [creating, setCreating] = useState<{ status?: TaskStatus } | null>(null);
  const [deleting, setDeleting] = useState<TaskResponse | null>(null);
  // "Start session" on a task with sub-tasks asks which ride along first.
  const [starting, setStarting] = useState<{ task: TaskResponse; subtasks: TaskResponse[] } | null>(null);

  const { data, error, isLoading, mutate } = useSWR(
    api ? ['workspace-tasks', projectId ?? ''] : null,
    () => api?.listTasks(projectId ? { projectId } : {}) ?? [],
    { revalidateOnFocus: true },
  );
  const loadedClass = useRevealClass(isLoading && !data);
  const viewSwitched = useChanged(view.mode);
  const revealClass = viewSwitched ? 'motion-fade-in' : loadedClass;
  const { data: labelData, mutate: mutateLabels } = useSWR(
    api ? ['workspace-task-labels'] : null,
    () => api?.listTaskLabels() ?? [],
    { revalidateOnFocus: false },
  );
  const tasks = useMemo(() => data ?? [], [data]);
  const labels = useMemo(() => labelData ?? [], [labelData]);

  // The Filter menu, as the Tasks page builds it.
  const viewerId = useCurrentUserId(api);
  const viewer = useCurrentUserPrincipal(api);
  const { profiles: agentProfiles } = useAgentProfiles();
  const assigneeAgents = useMemo(
    () => agentProfiles.filter((profile) => !profile.is_archived && !profile.team_id),
    [agentProfiles],
  );
  const labelOptions = useMemo(() => labelFilterOptions(labels, tasks), [labels, tasks]);
  const labelFilter = useMemo(() => activeLabelFilter(view.labelFilter, labelOptions), [view.labelFilter, labelOptions]);
  const assigneeFilter = useMemo(
    () => activeAssigneeFilter(view.assigneeFilter, assigneeAgents.map((agent) => agent.id)),
    [view.assigneeFilter, assigneeAgents],
  );
  const relationFilter = useMemo(() => activeRelationFilter(view.relationFilter), [view.relationFilter]);
  const filterState = useMemo<TaskFilterState>(
    () => ({
      agents: assigneeAgents,
      labels: labelOptions,
      assignee: assigneeFilter,
      relation: relationFilter,
      label: labelFilter,
      onAssigneeChange: (values) => updateView({ assigneeFilter: values }),
      onRelationChange: (values) => updateView({ relationFilter: values }),
      onLabelChange: (ids) => updateView({ labelFilter: ids }),
    }),
    [assigneeAgents, labelOptions, assigneeFilter, relationFilter, labelFilter, updateView],
  );
  const clearFilters = useCallback(
    () => updateView({ assigneeFilter: [], relationFilter: [], labelFilter: [] }),
    [updateView],
  );

  const visibleTasks = useMemo(
    () =>
      tasks
        .filter(
          (t) =>
            taskMatchesLabels(t, labelFilter) &&
            taskMatchesAssignee(t, assigneeFilter) &&
            taskMatchesRelation(t, relationFilter, viewerId) &&
            (view.showSubTasks || !t.parent_task_id),
        )
        .sort((a, b) => compareTasks(a, b, view.sortBy, view.sortDirection)),
    [tasks, labelFilter, assigneeFilter, relationFilter, viewerId, view.showSubTasks, view.sortBy, view.sortDirection],
  );
  // Over every task, so a parent the filters hide still resolves.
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
  const collapsed = useMemo(() => new Set(view.collapsed), [view.collapsed]);

  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const canEdit = useCallback(
    (task: TaskResponse) =>
      task.project_id === null || projectRoleAtLeast(projectById.get(task.project_id)?.role, 'editor'),
    [projectById],
  );
  const writableProjects = useMemo(() => projects.filter((p) => projectRoleAtLeast(p.role, 'editor')), [projects]);
  // A new task goes into the tab's project, which takes an editor; with no
  // project, it starts unfiled.
  const canCreate = project ? projectRoleAtLeast(project.role, 'editor') : true;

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

  // The create dialog's writes, as the Tasks page makes them. A failure is
  // the dialog's to report: it stays open for a retry.
  const submitNew = useCallback(
    async (values: TaskFormValues): Promise<TaskResponse | void> => {
      if (!api) return;
      const created = await api.createTask(newTaskRequest(values, tasks));
      await mutate((current) => [...(current ?? []), created], { revalidate: false });
      notifyOnboardingProgress();
      return created;
    },
    [api, tasks, mutate],
  );
  const addSubtask = useCallback(
    async (parent: TaskResponse, title: string) => {
      if (!api) return;
      const maxPosition = tasks.reduce((max, t) => Math.max(max, t.position), 0);
      const created = await api.createTask({
        title,
        parent_task_id: parent.id,
        project_id: parent.project_id,
        position: maxPosition + 1,
      });
      await mutate((current) => [...(current ?? []), created], { revalidate: false });
    },
    [api, tasks, mutate],
  );
  const createLabel = useCallback(
    async (name: string, teamId: string | null = null): Promise<TaskLabelResponse> => {
      if (!api) throw new Error('API not ready');
      const label = await api.createTaskLabel({ name, color: inlineLabelColor(name), team_id: teamId });
      await mutateLabels((current) => [...(current ?? []), label].sort((a, b) => a.name.localeCompare(b.name)), {
        revalidate: false,
      });
      return label;
    },
    [api, mutateLabels],
  );
  const openCreate = useCallback((status?: TaskStatus) => setCreating(status ? { status } : {}), []);

  const openTask = useCallback((task: TaskResponse) => openFromTool({ kind: 'task', taskId: task.id }), [openFromTool]);
  const openChatFor = useCallback(
    (taskId: string, subtaskIds: string[]) => ws.startTaskSession(taskId, subtaskIds, groupId),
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
  const toggleSection = useCallback(
    (status: TaskStatus) => {
      const next = new Set(collapsed);
      if (next.has(status)) next.delete(status);
      else next.add(status);
      updateView({ collapsed: [...next] });
    },
    [collapsed, updateView],
  );

  const pageHref = projectId ? `/dashboard/tasks?project=${encodeURIComponent(projectId)}` : '/dashboard/tasks';
  const onCreate = canCreate ? openCreate : undefined;

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-full min-h-0 flex-col" style={{ backgroundColor: PANEL_BG }}>
        {/* Bare buttons, like the other side-panel tabs' tool rows. */}
        <ToolRow>
          <TasksTabProjectMenu projects={pickableProjects} project={project} onSelect={pickProject} />
          <TaskFilterMenu state={filterState} onClear={clearFilters} variant="subtle" />
          <div className="min-w-0 flex-1" />
          <TaskViewModeMenu mode={view.mode} onChange={(mode) => updateView({ mode })} variant="subtle" />
          <TaskDisplayMenu
            showSubTasks={view.showSubTasks}
            properties={view.properties}
            sortBy={view.sortBy}
            sortDirection={view.sortDirection}
            onShowSubTasksChange={(showSubTasks) => updateView({ showSubTasks })}
            onPropertyChange={(key, value) => updateView({ properties: { ...view.properties, [key]: value } })}
            onSortByChange={(sortBy) => updateView({ sortBy })}
            onSortDirectionChange={(sortDirection) => updateView({ sortDirection })}
            variant="subtle"
          />
          {canCreate && (
            <Button
              variant="subtle"
              size="sm"
              className="h-7 gap-1 text-xs"
              onClick={() => openCreate()}
              disabled={!api}
            >
              <Plus className="size-3.5" />
              New task
            </Button>
          )}
          <Link
            href={pageHref}
            title="Open the Tasks page"
            aria-label="Open the Tasks page"
            className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <ExternalLink className="size-3.5" />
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
          <div className="flex flex-1 flex-col items-center justify-center gap-2 font-mono text-sm text-muted-foreground">
            {project ? 'No tasks in this project' : 'No tasks yet'}
            {canCreate && (
              <Button size="sm" className="gap-1 text-xs" onClick={() => openCreate()}>
                <Plus className="size-3.5" />
                New task
              </Button>
            )}
          </div>
        ) : visibleTasks.length === 0 && hasActiveFilters(filterState) ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 font-mono text-sm text-muted-foreground">
            No tasks match the filters
            <Button variant="outline" size="sm" className="text-xs" onClick={clearFilters}>
              Clear filters
            </Button>
          </div>
        ) : view.mode === 'board' ? (
          <div key="board" className={cn('custom-scrollbar min-h-0 flex-1 overflow-auto p-3', revealClass)}>
            <TaskBoard
              tasks={visibleTasks}
              projects={projects}
              parentById={tasksById}
              childProgressMap={childProgress}
              display={view.properties}
              onEdit={openTask}
              onPatch={patch}
              onDelete={setDeleting}
              onStartSession={startSession}
              onCreate={onCreate}
              canEdit={canEdit}
            />
          </div>
        ) : (
          <div key="list" className={cn('custom-scrollbar min-h-0 flex-1 overflow-y-auto p-2 pt-1', revealClass)}>
            <TaskList
              tasks={visibleTasks}
              projects={projects}
              parentById={tasksById}
              childProgressMap={childProgress}
              display={view.properties}
              collapsed={collapsed}
              onToggle={toggleSection}
              onEdit={openTask}
              onPatch={patch}
              onDelete={setDeleting}
              onStartSession={startSession}
              onCreate={onCreate}
              canEdit={canEdit}
            />
          </div>
        )}
      </div>
      <TaskDialog
        open={creating !== null}
        task={null}
        defaults={{ ...creating, project_id: project && canCreate ? project.id : '' }}
        projects={writableProjects}
        labels={labels}
        viewer={viewer}
        agentProfiles={agentProfiles}
        allTasks={tasks}
        onCreateLabel={createLabel}
        onAddSubtask={addSubtask}
        onClose={() => setCreating(null)}
        onSubmit={submitNew}
      />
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
