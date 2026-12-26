'use client';

// Board view for the human task tracker: 280px tinted status columns with
// headings, compact cards (priority icon, title, description preview, project
// chip, dates). Drag across columns writes {status}; reorder within a column
// writes {position}.

import { useRef } from 'react';
import {
  DndContext,
  DragOverlay,
  useDroppable,
} from '@dnd-kit/core';
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { CalendarClock, CalendarDays, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FlipList } from '@/components/ui/flip-list';
import {
  ProjectResponse,
  TaskResponse,
  TaskStatus,
  UpdateTaskRequest,
} from '@/lib/backend-api';
import {
  ChildProgressChip,
  LabelChips,
  ParentChip,
  PriorityIcon,
  TaskIdentifier,
  ProjectChip,
  STATUS_CONFIG,
  STATUS_ORDER,
  StatusHeading,
  TaskActionsMenu,
  TaskContextMenu,
  formatTaskDate,
  isPastDate,
} from '@/components/dashboard/task-ui';
import { TaskDispatchChip, dispatchChipState } from '@/components/dashboard/task-dispatch-chip';
import { WaitingOnPill } from '@/components/dashboard/waiting-on-pill';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { useCurrentUserId } from '@/lib/hooks/use-current-user-id';
import { waitingOnPeople } from '@/lib/task-questions';
import { settleDrop } from '@/lib/settle-drop';
import { cn } from '@/lib/utils';
import { TaskViewProperties } from './task-views';
import { ColumnShowMore } from './column-show-more';
import {
  MAX_GLIDING_TASKS,
  NO_LAYOUT_ANIMATION,
  columnDroppableId,
  useStatusColumnsDnd,
} from './use-status-dnd';

export const BOARD_COL_WIDTH = 280;

export type ChildProgressMap = Map<string, { done: number; total: number }>;
export type TasksById = Map<string, TaskResponse>;

function TaskCard({
  task,
  projects,
  parent,
  childProgress,
  display,
  onEdit,
  onPatch,
  onDelete,
  onStartSession,
  onCreateAutomation,
  viewerId = null,
  dragOverlay = false,
  readOnly = false,
}: {
  task: TaskResponse;
  projects: ProjectResponse[];
  parent?: TaskResponse;
  childProgress?: { done: number; total: number };
  display: TaskViewProperties;
  onEdit: (task: TaskResponse) => void;
  onPatch: (taskId: string, patch: UpdateTaskRequest) => void;
  onDelete: (task: TaskResponse) => void;
  onStartSession?: (task: TaskResponse) => void;
  onCreateAutomation?: (task: TaskResponse) => void;
  /** The signed-in user: "Waiting on you" vs "Waiting on Nick". */
  viewerId?: string | null;
  dragOverlay?: boolean;
  /** A task on a board shared below editor: opens, but offers nothing to change. */
  readOnly?: boolean;
}) {
  const project = projects.find((p) => p.id === task.project_id);
  const start = formatTaskDate(task.start_date);
  const due = formatTaskDate(task.due_date);
  const isClosed = task.status === 'done' || task.status === 'cancelled';
  const showParent = display.parent && !!parent;
  const showProject = display.project && !!project;
  const showLabels = display.labels && task.labels.length > 0;
  const showStart = display.startDate && !!start;
  const showDue = display.dueDate && !!due;
  const showProgress = display.childProgress && !!childProgress && childProgress.total > 0;
  const showChips = showParent || showProject || showLabels;
  // What an agent is doing with it, while it is doing something.
  const showDispatch = dispatchChipState(task.dispatch, '') !== null;
  // Whom an agent's open question waits on.
  const waitingOn = waitingOnPeople(task);
  const showWaiting = waitingOn.length > 0;
  const showMeta = showStart || showDue || showProgress || showDispatch || showWaiting;

  return (
    <div
      data-lifted={dragOverlay || undefined}
      className={cn(
        'group/card rounded-lg border border-border/60 bg-card px-2.5 py-3 shadow-xs',
        dragOverlay
          ? 'motion-lift rotate-(--motion-tilt) opacity-90 shadow-lg'
          : 'cursor-pointer transition-colors hover:border-foreground/15 hover:bg-accent/30',
      )}
      onClick={dragOverlay ? undefined : () => onEdit(task)}
    >
      {/* Row 1: identity + priority (left) + actions (right, on hover) */}
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5">
          {display.priority && <PriorityIcon priority={task.priority} />}
          <TaskIdentifier task={task} />
        </span>
        {!dragOverlay && !readOnly && (
          <span
            onClick={(e) => e.stopPropagation()}
            className="-my-1 opacity-0 transition-opacity group-hover/card:opacity-100"
          >
            <TaskActionsMenu
              task={task}
              projects={projects}
              onEdit={onEdit}
              onPatch={onPatch}
              onDelete={onDelete}
              onStartSession={onStartSession}
              onCreateAutomation={onCreateAutomation}
            />
          </span>
        )}
      </div>

      {/* Row 2: title */}
      <p className={cn('mt-1 text-sm font-medium leading-snug line-clamp-2', isClosed && 'text-muted-foreground')}>
        {task.title}
      </p>

      {task.description && (
        <p className="mt-1 text-xs text-muted-foreground line-clamp-1">{task.description}</p>
      )}

      {showChips && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {showParent && <ParentChip parent={parent} />}
          {showProject && <ProjectChip project={project} />}
          {showLabels && <LabelChips labels={task.labels} />}
        </div>
      )}

      {showMeta && (
        <div className="mt-2 flex items-center justify-end gap-2">
          {(showDispatch || showWaiting) && (
            <span className="mr-auto flex min-w-0 flex-wrap items-center gap-1">
              {showWaiting && <WaitingOnPill people={waitingOn} viewerId={viewerId} />}
              {showDispatch && <TaskDispatchChip dispatch={task.dispatch} />}
            </span>
          )}
          {showStart && (
            <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
              <CalendarClock className="size-3" />
              {start}
            </span>
          )}
          {showDue && (
            <span
              className={cn(
                'flex shrink-0 items-center gap-1 text-xs',
                !isClosed && isPastDate(task.due_date) ? 'text-red-500' : 'text-muted-foreground',
              )}
            >
              <CalendarDays className="size-3" />
              {due}
            </span>
          )}
          {showProgress && childProgress && (
            <ChildProgressChip done={childProgress.done} total={childProgress.total} />
          )}
        </div>
      )}
    </div>
  );
}

function SortableTaskCard(props: {
  task: TaskResponse;
  projects: ProjectResponse[];
  parent?: TaskResponse;
  childProgress?: { done: number; total: number };
  display: TaskViewProperties;
  onEdit: (task: TaskResponse) => void;
  onPatch: (taskId: string, patch: UpdateTaskRequest) => void;
  onDelete: (task: TaskResponse) => void;
  onStartSession?: (task: TaskResponse) => void;
  onCreateAutomation?: (task: TaskResponse) => void;
  viewerId?: string | null;
  readOnly?: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({
      id: props.task.id,
      disabled: props.readOnly,
      animateLayoutChanges: NO_LAYOUT_ANIMATION,
    });

  if (props.readOnly) {
    // No drag, no context menu: the card only opens.
    return (
      <div ref={setNodeRef} data-flip={props.task.id}>
        <TaskCard {...props} />
      </div>
    );
  }

  return (
    <TaskContextMenu
      task={props.task}
      projects={props.projects}
      onEdit={props.onEdit}
      onPatch={props.onPatch}
      onDelete={props.onDelete}
      onStartSession={props.onStartSession}
      onCreateAutomation={props.onCreateAutomation}
    >
      <div
        ref={setNodeRef}
        data-flip={props.task.id}
        data-flip-held={isDragging || undefined}
        style={{ transform: CSS.Transform.toString(transform), transition }}
        className={cn(isDragging && 'opacity-30')}
        {...attributes}
        {...listeners}
      >
        <TaskCard {...props} />
      </div>
    </TaskContextMenu>
  );
}

function BoardColumn({
  status,
  taskIds,
  total,
  expanded,
  onToggleExpanded,
  tasksById,
  projects,
  parentById,
  childProgressMap,
  display,
  onEdit,
  onPatch,
  onDelete,
  onStartSession,
  onCreateAutomation,
  onCreate,
  canEdit,
  viewerId,
}: {
  status: TaskStatus;
  /** The ids this column renders (a closed column's are capped). */
  taskIds: string[];
  /** Every card in the column, hidden ones included: the header count. */
  total: number;
  /** Expanded past the closed-column cap. */
  expanded: boolean;
  onToggleExpanded: (status: TaskStatus) => void;
  tasksById: Map<string, TaskResponse>;
  projects: ProjectResponse[];
  parentById?: TasksById;
  childProgressMap?: ChildProgressMap;
  display: TaskViewProperties;
  onEdit: (task: TaskResponse) => void;
  onPatch: (taskId: string, patch: UpdateTaskRequest) => void;
  onDelete: (task: TaskResponse) => void;
  onStartSession?: (task: TaskResponse) => void;
  onCreateAutomation?: (task: TaskResponse) => void;
  onCreate?: (status: TaskStatus) => void;
  canEdit?: (task: TaskResponse) => boolean;
  viewerId: string | null;
}) {
  // The column body is droppable so cards can be dropped on empty columns.
  const { setNodeRef, isOver } = useDroppable({ id: columnDroppableId(status) });

  // The column is as tall as the board (the row stretches it) and its body
  // scrolls on its own: the tint always covers the cards and the heading
  // stays put. Grown to fit instead, the stretch would make every column as
  // tall as the longest one, and the whole board would scroll its headings
  // away.
  return (
    <div
      style={{ width: BOARD_COL_WIDTH }}
      className={cn('flex min-h-0 shrink-0 flex-col rounded-xl p-2', STATUS_CONFIG[status].columnBg)}
    >
      <div className="mb-2 flex items-center justify-between px-1.5">
        <StatusHeading status={status} count={total} />
        {onCreate && (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 w-6 rounded-full p-0 text-muted-foreground"
            title="Add task"
            onClick={() => onCreate(status)}
          >
            <Plus className="size-3.5" />
          </Button>
        )}
      </div>
      <SortableContext items={taskIds} strategy={verticalListSortingStrategy}>
        <div
          ref={setNodeRef}
          data-flip-box={status}
          className={cn(
            'custom-scrollbar flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto rounded-lg p-1 transition-colors',
            isOver && 'bg-accent/60',
          )}
        >
          {taskIds.length === 0 && !isOver && (
            <p data-flip={`none:${status}`} className="py-8 text-center text-xs text-muted-foreground">No tasks</p>
          )}
          {taskIds.map((taskId) => {
            const task = tasksById.get(taskId);
            if (!task) return null;
            return (
              <SortableTaskCard
                key={taskId}
                task={task}
                projects={projects}
                parent={task.parent_task_id ? parentById?.get(task.parent_task_id) : undefined}
                childProgress={childProgressMap?.get(taskId)}
                display={display}
                onEdit={onEdit}
                onPatch={onPatch}
                onDelete={onDelete}
                onStartSession={onStartSession}
                onCreateAutomation={onCreateAutomation}
                viewerId={viewerId}
                readOnly={canEdit ? !canEdit(task) : false}
              />
            );
          })}
          <ColumnShowMore
            status={status}
            variant="board"
            total={total}
            visible={taskIds.length}
            expanded={expanded}
            onToggle={() => onToggleExpanded(status)}
          />
        </div>
      </SortableContext>
    </div>
  );
}

export function TaskBoard({
  tasks,
  projects,
  parentById,
  childProgressMap,
  display,
  manualOrder = true,
  onEdit,
  onPatch,
  onDelete,
  onStartSession,
  onCreateAutomation,
  onCreate,
  canEdit,
}: {
  /** Visible tasks, already filtered + ordered by the active view. */
  tasks: TaskResponse[];
  projects: ProjectResponse[];
  /** All tasks by id, for resolving a card's parent chip. */
  parentById?: TasksById;
  childProgressMap?: ChildProgressMap;
  display: TaskViewProperties;
  /** False when a non-manual ordering is active (disables position writes). */
  manualOrder?: boolean;
  onEdit: (task: TaskResponse) => void;
  onPatch: (taskId: string, patch: UpdateTaskRequest) => void;
  onDelete: (task: TaskResponse) => void;
  onStartSession?: (task: TaskResponse) => void;
  onCreateAutomation?: (task: TaskResponse) => void;
  onCreate?: (status: TaskStatus) => void;
  /**
   * Whether the caller may change this task (editor+ on its project). A card
   * it rejects can still be opened but not dragged, and has no actions menu.
   * Omitted ⇒ every task is editable.
   */
  canEdit?: (task: TaskResponse) => boolean;
}) {
  const {
    columns,
    visibleColumns,
    order,
    expanded,
    toggleExpanded,
    tasksById,
    activeTask,
    sensors,
    collisionDetection,
    dndHandlers,
  } = useStatusColumnsDnd(tasks, onPatch, manualOrder);
  const viewerId = useCurrentUserId(useAgentDashboard().api);
  const boardRef = useRef<HTMLDivElement>(null);

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      {...dndHandlers}
    >
      <FlipList listRef={boardRef} order={order} most={MAX_GLIDING_TASKS}>
        <div ref={boardRef} className="flex h-full gap-3">
          {STATUS_ORDER.map((status) => (
            <BoardColumn
              key={status}
              status={status}
              taskIds={visibleColumns[status]}
              total={columns[status].length}
              expanded={expanded.has(status)}
              onToggleExpanded={toggleExpanded}
              tasksById={tasksById}
              projects={projects}
              parentById={parentById}
              childProgressMap={childProgressMap}
              display={display}
              onEdit={onEdit}
              onPatch={onPatch}
              onDelete={onDelete}
              onStartSession={onStartSession}
              onCreateAutomation={onCreateAutomation}
              onCreate={onCreate}
              canEdit={canEdit}
              viewerId={viewerId}
            />
          ))}
        </div>
      </FlipList>
      <DragOverlay dropAnimation={settleDrop}>
        {activeTask ? (
          <div style={{ width: BOARD_COL_WIDTH - 24 }} className="cursor-grabbing">
            <TaskCard
              task={activeTask}
              projects={projects}
              display={display}
              onEdit={onEdit}
              onPatch={onPatch}
              onDelete={onDelete}
              viewerId={viewerId}
              dragOverlay
            />
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
