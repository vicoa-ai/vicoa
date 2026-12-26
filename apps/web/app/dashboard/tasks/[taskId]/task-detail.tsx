'use client';

// The task detail body: a markdown description, its properties, and a timeline
// that interleaves comments, generated activity and the agent sessions the
// task spawned. Two hosts render it:
//
// - `variant="page"`: the task route (`page.tsx`), with the property rail on
//   the right; also a session workspace's task tab while the tab is wide
//   enough for the rail.
// - `variant="panel"`: the peek panel a dashboard plugin page opens beside its
//   own content (`task-detail-panel.tsx`), one column; also a narrow workspace
//   task tab.
//
// Data, polling and writes are one hook (`use-task-detail.ts`) for both, and
// the dialogs (sub-task picker for Start session, comment delete) live here,
// so the two variants differ only in layout.

import { useCallback, useState, type JSX } from 'react';
import { useRouter } from 'next/navigation';

import { projectRoleAtLeast, TaskCommentResponse, TaskResponse } from '@/lib/backend-api';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useRevealClass } from '@/lib/hooks/use-reveal-class';
import { cn } from '@/lib/utils';
import { CommentComposer } from './comment-composer';
import { EditableDescription, EditableTitle } from './inline-fields';
import { ParentTaskLink, SubTasksSection } from './sub-tasks';
import { TaskBreadcrumb } from './task-breadcrumb';
import { TaskDetailPanel } from './task-detail-panel';
import { TaskDetailSkeleton } from './task-detail-skeleton';
import { TaskPropertyRail } from './task-property-rail';
import { CreatedInSession, ReactionRow, TaskTimeline } from './task-timeline';
import {
  composerWake,
  type TaskDetailModel,
  type TaskReferenceData,
  useTaskDetail,
  useTaskReferenceData,
} from './use-task-detail';
import { StartSessionDialog } from '../start-session-dialog';
import { isClosedStatus } from '../task-views';

export interface TaskDetailProps {
  taskId: string;
  variant: 'page' | 'panel';
  /** Open a session from any session link ("Created in", "via", a session card's Open); the panel host may show it in the panel instead of navigating. Default: the link navigates to /dashboard/sessions/<id>. Modifier and middle clicks always open the link the browser's way. */
  onOpenSession?: (sessionId: string) => void;
  /** Fired whenever the task (re)loads, e.g. so a host can show its title. */
  onLoaded?: (task: TaskResponse) => void;
  /** "Start session" chose the task (and the sub-tasks that ride along): a host
   *  that can start one in place (a session's workspace) takes it from here.
   *  Default: the New Session page. */
  onStartSession?: (taskId: string, subtaskIds: string[]) => void;
  /** Panel only: merged onto the column, e.g. to change its padding. */
  className?: string;
  /** "Tasks" in the breadcrumb, for a host with a list to go back to. */
  onBack?: () => void;
}

export function TaskDetail(props: TaskDetailProps): JSX.Element {
  const reference = useTaskReferenceData();
  // Keyed by task. The panel switches tasks in place (J/K), and a fresh body
  // per task is what makes that clean: no previous task on screen while the
  // next one loads (the skeleton shows instead), no draft, open dialog or
  // revealed property carried across, and a response still in flight for the
  // previous task lands on a component that is gone instead of on this one.
  return <TaskDetailBody key={props.taskId} {...props} reference={reference} />;
}

function TaskDetailBody({
  taskId,
  variant,
  onOpenSession,
  onLoaded,
  onStartSession,
  className,
  onBack,
  reference,
}: TaskDetailProps & { reference: TaskReferenceData }) {
  const router = useRouter();
  const model = useTaskDetail(taskId, reference, onLoaded);
  const { task, allTasks, comments, isLoading, error, errorStatus } = model;
  const revealClass = useRevealClass(isLoading);

  // Properties the user asked for that have no value yet. A property shows
  // when it is set OR revealed — the rail stays short by default instead of
  // being a wall of "Unassigned / None / None".
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  // Set when "Start session" is fired on a task that has sub-tasks — opens the
  // picker so the user can choose which ride along (same flow as the board).
  const [sessionDialog, setSessionDialog] = useState<{
    task: TaskResponse;
    subtasks: TaskResponse[];
  } | null>(null);
  // The comment whose Delete was picked, while its confirmation is open.
  const [deletingComment, setDeletingComment] = useState<TaskCommentResponse | null>(null);

  // "Start session" seeds a new agent session from this task — the same path
  // as the board's context-menu action: with sub-tasks, open the picker first;
  // without, go straight to the New Session page.
  const startSession = useCallback(() => {
    if (!task) return;
    const children = allTasks.filter((t) => t.parent_task_id === task.id);
    if (children.length === 0) {
      if (onStartSession) onStartSession(task.id, []);
      else router.push(`/dashboard/sessions/new?taskId=${task.id}`);
      return;
    }
    setSessionDialog({ task, subtasks: children });
  }, [router, task, allTasks, onStartSession]);

  // Picker confirmed: carry the chosen sub-task ids to the New Session page,
  // which seeds them into the prompt and advances their status with the parent.
  const confirmStartSession = useCallback(
    (selectedIds: string[]) => {
      if (!sessionDialog) return;
      setSessionDialog(null);
      if (onStartSession) {
        onStartSession(sessionDialog.task.id, selectedIds);
        return;
      }
      const params = new URLSearchParams({ taskId: sessionDialog.task.id });
      if (selectedIds.length > 0) params.set('subtasks', selectedIds.join(','));
      router.push(`/dashboard/sessions/new?${params.toString()}`);
    },
    [router, sessionDialog, onStartSession],
  );

  if (isLoading) {
    return <TaskDetailSkeleton variant={variant} className={className} withTasks={onBack !== undefined} />;
  }

  if (error || !task) {
    const frame = variant === 'panel' ? cn('space-y-4 px-4 py-4', className) : 'mx-auto max-w-5xl space-y-4 px-6 py-8';
    return (
      <div className={frame}>
        <TaskBreadcrumb identifier={null} onBack={onBack} />
        <p className="text-sm text-muted-foreground">
          {errorStatus === 404 || !error ? 'Task not found' : "Couldn't load this task"}
        </p>
      </div>
    );
  }

  const requestDeleteComment = (commentId: string) =>
    setDeletingComment(comments.find((c) => c.id === commentId) ?? null);

  const dialogs = (
    <>
      <StartSessionDialog
        open={!!sessionDialog}
        parentTask={sessionDialog?.task ?? null}
        subtasks={sessionDialog?.subtasks ?? []}
        onClose={() => setSessionDialog(null)}
        onConfirm={confirmStartSession}
      />

      <ConfirmDialog
        open={deletingComment !== null}
        onOpenChange={(open) => {
          if (!open) setDeletingComment(null);
        }}
        title="Delete comment"
        description="Are you sure you want to delete this comment? This action cannot be undone."
        preview={
          deletingComment?.body && (
            <div className="line-clamp-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
              {deletingComment.body}
            </div>
          )
        }
        onConfirm={() => {
          if (deletingComment) void model.deleteComment(deletingComment.id);
        }}
      />
    </>
  );

  if (variant === 'panel') {
    return (
      <TaskDetailPanel
        task={task}
        model={model}
        className={cn(className, revealClass)}
        onStartSession={startSession}
        onOpenSession={onOpenSession}
        onRequestDeleteComment={requestDeleteComment}
        onBack={onBack}
      >
        {dialogs}
      </TaskDetailPanel>
    );
  }

  return (
    <TaskDetailPage
      task={task}
      model={model}
      className={revealClass}
      revealed={revealed}
      onReveal={(key) => setRevealed((prev) => new Set(prev).add(key))}
      onStartSession={startSession}
      onOpenSession={onOpenSession}
      onRequestDeleteComment={requestDeleteComment}
      onBack={onBack}
    >
      {dialogs}
    </TaskDetailPage>
  );
}

function TaskDetailPage({
  task,
  model,
  className,
  revealed,
  onReveal,
  onStartSession,
  onOpenSession,
  onRequestDeleteComment,
  onBack,
  children,
}: {
  task: TaskResponse;
  model: TaskDetailModel;
  className?: string;
  revealed: Set<string>;
  onReveal: (key: string) => void;
  onStartSession: () => void;
  onOpenSession?: (sessionId: string) => void;
  onRequestDeleteComment: (commentId: string) => void;
  onBack?: () => void;
  /** The dialogs. */
  children: React.ReactNode;
}) {
  const {
    comments,
    activity,
    sessions,
    sessionRefs,
    people,
    taskReactions,
    viewer,
    canEdit,
    canComment,
    roleOf,
    subTasks,
    parentTask,
    siblingTasks,
    mentionTarget,
    progressById,
    patchTask,
    postComment,
    editComment,
    toggleReaction,
    addSubTask,
    setSubTaskStatus,
    agentProfiles,
  } = model;

  return (
    <div className={cn('mx-auto max-w-5xl px-6 py-8', className)}>
      <div className="flex gap-10">
        <div className="min-w-0 flex-1 space-y-6">
          <div className="space-y-3">
            <TaskBreadcrumb identifier={task.identifier} onBack={onBack} />
            <EditableTitle
              value={task.title}
              onSave={(title) => void patchTask({ title })}
              readOnly={!canEdit}
            />
            <ParentTaskLink task={task} parent={parentTask} siblings={siblingTasks} />
            <CreatedInSession
              sessionRef={sessionRefs.find((ref) => ref.id === task.created_in_instance_id)}
              onOpenSession={onOpenSession}
            />
            <EditableDescription
              // One editor per task: its undo history and in-flight edit
              // belong to the task they were made on.
              key={task.id}
              value={task.description}
              onSave={(description) => void patchTask({ description })}
              readOnly={!canEdit}
              mentionTarget={mentionTarget}
              taskId={task.id}
            />
            {/* The task itself is reactable, like an issue's opening post. */}
            <ReactionRow
              reactions={taskReactions}
              viewer={viewer}
              onToggle={
                canComment ? (emoji) => void toggleReaction('task', task.id, emoji) : undefined
              }
            />
          </div>

          <SubTasksSection
            key={task.id}
            subTasks={subTasks}
            progressById={progressById}
            viewer={viewer}
            canAdd={canEdit}
            canEditTask={(t) => projectRoleAtLeast(roleOf(t), 'editor')}
            onAdd={addSubTask}
            onStatusChange={(t, status) => void setSubTaskStatus(t, status)}
          />

          <div className="space-y-3 border-t pt-6">
            <TaskTimeline
              comments={comments}
              activity={activity}
              sessions={sessions}
              sessionRefs={sessionRefs}
              viewer={viewer}
              onOpenSession={onOpenSession}
              onToggleCommentReaction={
                canComment
                  ? (commentId, emoji) => void toggleReaction('comment', commentId, emoji)
                  : undefined
              }
              onReply={
                canComment
                  ? (parentCommentId, body) => postComment(body, parentCommentId)
                  : undefined
              }
              onEditComment={canComment ? editComment : undefined}
              onDeleteComment={canComment ? onRequestDeleteComment : undefined}
              composerAgents={agentProfiles}
          composerPeople={people}
              taskClosed={isClosedStatus(task.status)}
            />
            {/* The bottom composer always starts a new thread; replying is
                the affordance inside a thread. An answer to an agent's
                question goes through it too: sending wakes the agent. */}
            {canComment ? (
              <CommentComposer
                onSubmit={(body) => postComment(body)}
                agents={agentProfiles}
                people={people}
            viewerId={viewer?.id ?? null}
            wake={composerWake(task, viewer?.id ?? null)}
              />
            ) : (
              <p className="text-xs text-muted-foreground">
                You can view this task. Commenting needs commenter access to its project.
              </p>
            )}
          </div>
        </div>

        <TaskPropertyRail
          task={task}
          model={model}
          revealed={revealed}
          onReveal={onReveal}
          onStartSession={onStartSession}
          onOpenSession={onOpenSession}
        />
      </div>

      {children}
    </div>
  );
}
