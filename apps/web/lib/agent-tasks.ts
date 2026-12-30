import { dispatchChipState } from '@/components/dashboard/task-dispatch-chip';
import type { TaskResponse } from '@/lib/backend-api';
import { isWaitingOn } from '@/lib/task-questions';

export type TaskStanding = 'waiting' | 'in_progress';

type StandingFields = Pick<TaskResponse, 'status' | 'open_questions' | 'dispatch' | 'assigned_by'>;

function isOpenTask({ status }: Pick<TaskResponse, 'status'>): boolean {
  return status !== 'done' && status !== 'cancelled';
}

/**
 * Whose turn it is on an agent's task: the viewer's, or the agent's, which is at
 * work. Null when it is neither. An agent never closes a task itself, so one that
 * is in review, or that it couldn't start on, waits on the person who assigned it.
 */
export function taskStanding(task: StandingFields, viewerId: string | null): TaskStanding | null {
  if (!isOpenTask(task)) return null;
  if (isWaitingOn(task, viewerId)) return 'waiting';
  const run = dispatchChipState(task.dispatch, '')?.tone;
  if (run === 'working') return 'in_progress';
  const needsAPerson = run === 'failed' || (run === undefined && task.status === 'in_review');
  if (needsAPerson) return isSomeoneElses(task, viewerId) ? null : 'waiting';
  return task.status === 'in_progress' ? 'in_progress' : null;
}

function isSomeoneElses({ assigned_by }: StandingFields, viewerId: string | null): boolean {
  return assigned_by?.type === 'user' && !!viewerId && assigned_by.id !== viewerId;
}

/** The tasks that wait on the viewer, then those at work, each newest first. */
export function standingTasks(
  tasks: readonly TaskResponse[],
  viewerId: string | null,
): { task: TaskResponse; standing: TaskStanding }[] {
  const newestFirst = [...tasks].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const standing = newestFirst.flatMap((task) => {
    const its = taskStanding(task, viewerId);
    return its ? [{ task, standing: its }] : [];
  });
  return [
    ...standing.filter((row) => row.standing === 'waiting'),
    ...standing.filter((row) => row.standing === 'in_progress'),
  ];
}
