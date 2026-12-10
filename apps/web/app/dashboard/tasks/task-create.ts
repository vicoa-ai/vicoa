import type { CreateTaskRequest, TaskResponse, UpdateTaskRequest } from '@/lib/backend-api';
import type { TaskFormValues } from './task-dialog';

/** ISO timestamp from a yyyy-mm-dd date input ('' → null). */
export function fromDateInputValue(value: string): string | null {
  return value ? `${value}T00:00:00Z` : null;
}

/** What the task dialog's form sets, as a create or an update request. */
export function taskFormRequest(values: TaskFormValues): CreateTaskRequest & UpdateTaskRequest {
  return {
    title: values.title.trim(),
    description: values.description.trim() || null,
    project_id: values.project_id || null,
    status: values.status,
    priority: values.priority,
    label_ids: values.label_ids,
    parent_task_id: values.parent_task_id,
    start_date: fromDateInputValue(values.start_date),
    due_date: fromDateInputValue(values.due_date),
  };
}

/** A new task from the dialog's form, appended after every task in `tasks`.
 *  An agent assignee starts on it right away (unless it's in Backlog), placed
 *  by the server. */
export function newTaskRequest(values: TaskFormValues, tasks: readonly TaskResponse[]): CreateTaskRequest {
  const maxPosition = tasks.reduce((max, t) => Math.max(max, t.position), 0);
  return {
    ...taskFormRequest(values),
    position: maxPosition + 1,
    assignee_type: values.assignee?.type ?? null,
    assignee_id: values.assignee?.id ?? null,
  };
}
