import { useMemo } from 'react';
import useSWR, { mutate } from 'swr';

import { getBackendAPI, type TaskResponse } from '@/lib/backend-api';
import { useRefreshAfter } from '@/lib/hooks/use-refresh-after';
import { useTaskLiveRefresh } from '@/lib/use-task-live-refresh';

const KEY = 'agent-tasks';
const NO_TASKS: TaskResponse[] = [];
const NO_SESSION_IDS: string[] = [];

/** The tasks assigned to an agent, closed ones included. Read again when
 *  `messageCount` changes: its chat may have given it another. */
export function useAgentTasks(
  agentProfileId: string,
  messageCount = 0,
): { tasks: TaskResponse[]; loaded: boolean } {
  const { data, mutate: refresh } = useSWR(
    [KEY, agentProfileId],
    () => getBackendAPI(true).listTasks({ assignee: agentProfileId }),
    { shouldRetryOnError: false },
  );
  const tasks = data ?? NO_TASKS;
  useRefreshAfter(messageCount, refresh);
  const dispatches = useMemo(() => tasks.map((task) => task.dispatch), [tasks]);
  useTaskLiveRefresh({ dispatches, sessionIds: NO_SESSION_IDS, reload: refresh });
  return { tasks, loaded: data !== undefined };
}

/** After a change to a task made elsewhere on the page. */
export function refreshAgentTasks(): void {
  void mutate((key) => Array.isArray(key) && key[0] === KEY);
}
