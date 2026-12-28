import { useCallback, useState } from 'react';

import type { TaskView } from '@/app/dashboard/tasks/task-views';
import { tabRequest } from '@/lib/workspace/tab-request';

/** What a Tasks tab opened on an agent's tasks filters by, apart from the view
 *  the person keeps for the tab. */
export type TasksFilters = Pick<TaskView, 'assigneeFilter' | 'relationFilter' | 'labelFilter'>;

/** By tab id, outside the component: opening a task from the list unmounts it. */
const filtersOfTab = new Map<string, TasksFilters>();

const { ask, useTake } = tabRequest<string>();

/** Has the Tasks tab show an agent's tasks: the one on screen, or the one about to open. */
export const askTasksOf: (agentProfileId: string) => void = ask;

/** Null while the tab shows the view it keeps. */
export function useAskedTasks(
  tabId: string,
  onAsked: () => void,
): [TasksFilters | null, (filters: TasksFilters) => void] {
  const [filters, setFilters] = useState(() => filtersOfTab.get(tabId) ?? null);
  const change = useCallback(
    (next: TasksFilters) => {
      filtersOfTab.set(tabId, next);
      setFilters(next);
    },
    [tabId],
  );
  useTake(
    useCallback(
      (agentProfileId: string) => {
        change({ assigneeFilter: [agentProfileId], relationFilter: [], labelFilter: [] });
        onAsked();
      },
      [change, onAsked],
    ),
  );
  return [filters, change];
}
