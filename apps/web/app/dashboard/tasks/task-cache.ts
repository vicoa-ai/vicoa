// Stale-while-revalidate cache for the Tasks page: the module-level copy
// survives route changes, the one on disk (lib/client-cache.ts) a reload.

import type {
  ProjectResponse,
  TaskLabelResponse,
  TaskResponse,
} from '@/lib/backend-api';
import { cachedList, clientCache } from '@/lib/client-cache';

export interface TasksCacheData {
  projects: ProjectResponse[];
  tasks: TaskResponse[];
  labels: TaskLabelResponse[];
}

const stored = cachedList<TasksCacheData>('tasks');

let cache: TasksCacheData | null = null;
clientCache.onClear(() => {
  cache = null;
});

export function getTasksCache(): TasksCacheData | null {
  return cache;
}

export function readStoredTasks(): Promise<TasksCacheData | null> {
  return stored.read();
}

export function setTasksCache(data: TasksCacheData): void {
  cache = data;
  stored.save(data);
}
