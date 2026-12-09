'use client';

// Local (per-device) saved views for the tasks page. Each view is a named
// preset holding its own display mode + filters + collapsed sections; the
// tabs strip (task-views-bar.tsx) lets the user create/switch/rename them.
//
// Persisted through lib/desktop-prefs.ts, so on the desktop app they live in
// the hand-editable settings.json and on web they fall back to localStorage.
// There is no backend model — views don't sync across devices (matching the
// tasks surface, which is web/desktop-only today). The `+` on the tab strip
// is also the future home for "Connect Linear / GitLab" integrations.

import { getPref, setPref } from '@/lib/desktop-prefs';
import type {
  TaskLabelResponse,
  TaskPriority,
  TaskResponse,
  TaskStatus,
} from '@/lib/backend-api';

export type TaskViewMode = 'list' | 'board';

/**
 * How tasks are ordered within each status group (the "Display → Ordering"
 * menu). 'position' is the manual drag order (except in Done/Cancelled,
 * which list newest first, see compareTasks); the rest map to a
 * `TaskResponse` field. 'status' is intentionally absent — the list/board are
 * always grouped by status (sections / columns), so sorting by it is a no-op.
 */
export type TaskSortField =
  | 'position'
  | 'priority'
  | 'start_date'
  | 'due_date'
  | 'created_at'
  | 'updated_at'
  | 'title';

export type TaskSortDirection = 'asc' | 'desc';

export const DEFAULT_TASK_SORT: TaskSortField = 'position';
export const DEFAULT_TASK_SORT_DIRECTION: TaskSortDirection = 'asc';

/** Ordered entries for the Display popover's "Ordering" dropdown. */
export const TASK_SORT_OPTIONS: { key: TaskSortField; label: string }[] = [
  { key: 'position', label: 'Manual' },
  { key: 'priority', label: 'Priority' },
  { key: 'start_date', label: 'Start date' },
  { key: 'due_date', label: 'Due date' },
  { key: 'created_at', label: 'Created date' },
  { key: 'updated_at', label: 'Updated date' },
  { key: 'title', label: 'Title' },
];

// Highest priority first (urgent → none), matching PRIORITY_ORDER in task-ui.
const PRIORITY_RANK: Record<TaskPriority, number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
  none: 4,
};

/**
 * Statuses whose column only ever grows: nothing moves a task out of Done or
 * Cancelled on its own, so these two are capped (CLOSED_COLUMN_LIMIT) and
 * listed newest first rather than left to pile up.
 */
export function isClosedStatus(status: TaskStatus): boolean {
  return status === 'done' || status === 'cancelled';
}

/**
 * Cards a closed column shows until "Show N more" expands it (all at once:
 * every task is already loaded, so the cap is about attention, not paging).
 * 15 fills a tall screen's board column (10 left a large display half empty);
 * a board column scrolls on its own, so a longer one costs the other columns
 * nothing, and in the list it is 540px of rows between Blocked and Cancelled.
 * Open columns are never capped: they get worked down.
 */
export const CLOSED_COLUMN_LIMIT = 15;

/**
 * The ids a column renders: the first `limit`, plus the card being dragged if
 * it sits past the cap (a drop preview must never vanish into the hidden tail).
 */
export function capColumnIds(
  ids: string[],
  limit: number,
  activeId: string | null,
): string[] {
  if (ids.length <= limit) return ids;
  return ids.filter((id, index) => index < limit || id === activeId);
}

/**
 * Comparator for the chosen ordering. Tasks are grouped by status first, so
 * every rule below only ever compares two tasks from the same column (that
 * grouping is invisible, since the list and board bucket by status anyway,
 * but it keeps the mixed rules below a total order).
 *
 * Manual ('position') is the drag order and has no direction. A closed column
 * is the exception: a finished task keeps the position it had in its open
 * column, so that order would bury today's work among older done tasks, and
 * the column cap would hide it. Closed columns list the most recently updated
 * first instead.
 *
 * The other orderings honour asc/desc, except that a task without the start or
 * due date being sorted on goes last either way: a missing due date is not
 * "early". Equal keys fall back to creation time, then id, so the order holds
 * still across renders. Timestamps and dates are ISO-8601 strings, which
 * compare chronologically as plain strings.
 */
export function compareTasks(
  a: TaskResponse,
  b: TaskResponse,
  sortBy: TaskSortField,
  direction: TaskSortDirection,
): number {
  if (a.status !== b.status) return a.status.localeCompare(b.status);
  const fallback = () => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);

  if (sortBy === 'position') {
    const primary = isClosedStatus(a.status)
      ? b.updated_at.localeCompare(a.updated_at)
      : a.position - b.position;
    return primary || fallback();
  }

  if (sortBy === 'start_date' || sortBy === 'due_date') {
    const aDate = a[sortBy];
    const bDate = b[sortBy];
    if (!aDate || !bDate) {
      // Undated after dated, whichever way the list runs.
      if (aDate) return -1;
      if (bDate) return 1;
      return fallback();
    }
    return orient(aDate.localeCompare(bDate), direction) || fallback();
  }

  return orient(ascendingBy(a, b, sortBy), direction) || fallback();
}

/** Flip an ascending comparison for a descending list. */
function orient(ascending: number, direction: TaskSortDirection): number {
  return direction === 'desc' ? -ascending : ascending;
}

/** Ascending comparison on one of the always-present sort keys. */
function ascendingBy(
  a: TaskResponse,
  b: TaskResponse,
  sortBy: 'priority' | 'title' | 'created_at' | 'updated_at',
): number {
  switch (sortBy) {
    case 'priority':
      return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    case 'title':
      return a.title.localeCompare(b.title);
    case 'created_at':
    case 'updated_at':
      return a[sortBy].localeCompare(b[sortBy]);
  }
}

/**
 * Which properties render on a task's list row / board card (the "Display →
 * Properties" menu). Priority/title always show; these are the
 * optional ones the user can hide per view.
 */
export interface TaskViewProperties {
  priority: boolean;
  labels: boolean;
  project: boolean;
  startDate: boolean;
  dueDate: boolean;
  childProgress: boolean;
  parent: boolean;
}

export const DEFAULT_TASK_PROPERTIES: TaskViewProperties = {
  priority: true,
  labels: true,
  project: true,
  startDate: true,
  dueDate: true,
  childProgress: true,
  parent: true,
};

/** Ordered labels for the Display popover. */
export const TASK_PROPERTY_OPTIONS: { key: keyof TaskViewProperties; label: string }[] = [
  { key: 'priority', label: 'Priority' },
  { key: 'project', label: 'Project' },
  { key: 'labels', label: 'Labels' },
  { key: 'startDate', label: 'Start date' },
  { key: 'dueDate', label: 'Due date' },
  { key: 'childProgress', label: 'Sub-task progress' },
  { key: 'parent', label: 'Parent' },
];

/**
 * `projectFilter` value for unfiled tasks (`project_id` null). "No project" is
 * not a project row, so it needs its own sentinel beside the project ids.
 */
export const NO_PROJECT_FILTER = 'none';

/**
 * A saved project filter in today's shape: project ids and/or
 * `NO_PROJECT_FILTER`, deduped, empty for every project. A view saved while
 * the picker took one project holds a single string, with 'all' for every
 * project.
 */
function normalizeProjectFilter(raw: unknown): string[] {
  if (typeof raw === 'string') return raw && raw !== 'all' ? [raw] : [];
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((value): value is string => typeof value === 'string'))];
}

/**
 * The view's project filter narrowed to projects the caller can still see,
 * plus "No project". A project deleted, archived or unshared after it was
 * picked would otherwise keep the view matching nothing, with no row in the
 * menu to unpick.
 */
export function activeProjectFilter(
  projectFilter: readonly string[],
  projects: readonly { id: string }[],
): Set<string> {
  const known = new Set<string>([NO_PROJECT_FILTER, ...projects.map((p) => p.id)]);
  return new Set(projectFilter.filter((value) => known.has(value)));
}

/**
 * A task passes when it is filed in any of the active projects, or is unfiled
 * while "No project" is active (none active = every project).
 */
export function taskMatchesProjects(
  task: Pick<TaskResponse, 'project_id'>,
  active: ReadonlySet<string>,
): boolean {
  return active.size === 0 || active.has(task.project_id ?? NO_PROJECT_FILTER);
}

/**
 * The project a new task starts in while the view is filtered to projects, so
 * "New task" files it where the user is looking: the first one the view
 * shows, in the order of `writableProjects` (the picker's order), that the
 * caller can file into. `undefined` (the dialog starts unfiled) for every
 * project, for "No project" alone, and when the caller can file into none of
 * them (a stale saved view, or viewer-only boards).
 */
export function createProjectDefault(
  projectFilter: ReadonlySet<string>,
  writableProjects: readonly { id: string }[],
): string | undefined {
  return writableProjects.find((p) => projectFilter.has(p.id))?.id;
}

/**
 * Labels the filter can offer: the caller's vocabulary plus any label already
 * on a task. A board shared by another person carries that owner's labels,
 * which `listTaskLabels` does not return, so they come from the tasks. Deduped
 * by id and sorted by name.
 */
export function labelFilterOptions(
  vocabulary: TaskLabelResponse[],
  tasks: TaskResponse[],
): TaskLabelResponse[] {
  const byId = new Map<string, TaskLabelResponse>();
  for (const label of vocabulary) byId.set(label.id, label);
  for (const task of tasks) {
    for (const label of task.labels) {
      if (!byId.has(label.id)) byId.set(label.id, label);
    }
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The view's label filter narrowed to labels that still exist. A label
 * deleted after it was picked would otherwise leave the view matching
 * nothing, with no chip in the menu to unpick.
 */
export function activeLabelFilter(
  labelFilter: string[],
  options: TaskLabelResponse[],
): Set<string> {
  const known = new Set(options.map((label) => label.id));
  return new Set(labelFilter.filter((id) => known.has(id)));
}

/** A task passes when it carries any of the active labels (none active = all). */
export function taskMatchesLabels(task: TaskResponse, active: Set<string>): boolean {
  return active.size === 0 || task.labels.some((label) => active.has(label.id));
}

/**
 * Assignee filter values: `ASSIGNEE_NONE` (unassigned) or an agent profile id.
 * "Me" is not one of them any more: it lives in the Relation to me dimension
 * ("Assigned to me"), so the filter bar offers "me" in one place only.
 * `ASSIGNEE_ME` is the value views saved before that, migrated by
 * `normalizeView`.
 */
export const ASSIGNEE_ME = 'me';
export const ASSIGNEE_NONE = 'none';

/**
 * The view's assignee filter narrowed to values that still mean something: an
 * agent deleted or archived after it was picked would otherwise leave the view
 * matching nothing, with no row in the menu to unpick.
 */
export function activeAssigneeFilter(
  assigneeFilter: string[],
  agentIds: readonly string[],
): Set<string> {
  const known = new Set<string>([ASSIGNEE_NONE, ...agentIds]);
  return new Set(assigneeFilter.filter((value) => known.has(value)));
}

/**
 * A task passes when its assignee is any of the active values (none active =
 * all). A task assigned to a person passes only the Relation to me dimension.
 */
export function taskMatchesAssignee(
  task: Pick<TaskResponse, 'assignee_type' | 'assignee_id'>,
  active: Set<string>,
): boolean {
  if (active.size === 0) return true;
  if (!task.assignee_id) return active.has(ASSIGNEE_NONE);
  return task.assignee_type === 'agent' && active.has(task.assignee_id);
}

/**
 * How a task relates to the signed-in user: `assigned` (they are its
 * assignee) or `waiting` (an agent's question on it waits on them). Kept as
 * words rather than an id so a saved view follows whoever is signed in.
 */
export type TaskRelation = 'assigned' | 'waiting';

/** Ordered entries for the Relation to me picker. */
export const TASK_RELATION_OPTIONS: { key: TaskRelation; label: string }[] = [
  { key: 'assigned', label: 'Assigned to me' },
  { key: 'waiting', label: 'Waiting on me' },
];

function isTaskRelation(value: unknown): value is TaskRelation {
  return value === 'assigned' || value === 'waiting';
}

/** The view's relation filter without values this build doesn't know. */
export function activeRelationFilter(relationFilter: readonly string[]): Set<TaskRelation> {
  return new Set(relationFilter.filter(isTaskRelation));
}

/**
 * A task passes when it relates to the viewer in any of the active ways (none
 * active = all). `viewerId` is null until the signed-in user is known; then
 * nothing matches rather than everything.
 */
export function taskMatchesRelation(
  task: Pick<TaskResponse, 'assignee_type' | 'assignee_id' | 'open_questions'>,
  active: Set<TaskRelation>,
  viewerId: string | null,
): boolean {
  if (active.size === 0) return true;
  if (viewerId === null) return false;
  if (
    active.has('assigned') &&
    task.assignee_type === 'user' &&
    task.assignee_id === viewerId
  ) {
    return true;
  }
  return (
    active.has('waiting') &&
    (task.open_questions ?? []).some((question) => question.addressee.id === viewerId)
  );
}

export interface TaskView {
  id: string;
  name: string;
  mode: TaskViewMode;
  /** Project ids and/or NO_PROJECT_FILTER; a task shows when it is in any of
   *  them. Empty = every project. */
  projectFilter: string[];
  /** Label ids; a task shows when it has any of them. Empty = no label filter. */
  labelFilter: string[];
  /** ASSIGNEE_NONE / agent profile ids; a task shows when its assignee is any
   *  of them. Empty = no assignee filter. */
  assigneeFilter: string[];
  /** How the task relates to the viewer; a task shows when it relates in any
   *  of these ways. Empty = no relation filter. */
  relationFilter: TaskRelation[];
  /** When false, sub-tasks (tasks with a parent) are hidden — parents only. */
  showSubTasks: boolean;
  /** Which optional properties render on rows/cards. */
  properties: TaskViewProperties;
  /** Field tasks are ordered by within each status group. */
  sortBy: TaskSortField;
  /** Sort direction; ignored when `sortBy` is 'position' (manual). */
  sortDirection: TaskSortDirection;
  /** Statuses collapsed in list view. */
  collapsed: TaskStatus[];
}

const VIEWS_KEY = 'tasks:views';
const ACTIVE_VIEW_KEY = 'tasks:activeView';

let idCounter = 0;

/** A stable-enough id without pulling in a uuid dep. */
function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  idCounter += 1;
  return `view-${idCounter}-${idCounter * 2654435761}`;
}

export function defaultView(): TaskView {
  return {
    id: newId(),
    name: 'All tasks',
    mode: 'board',
    projectFilter: [],
    labelFilter: [],
    assigneeFilter: [],
    relationFilter: [],
    showSubTasks: true,
    properties: { ...DEFAULT_TASK_PROPERTIES },
    sortBy: DEFAULT_TASK_SORT,
    sortDirection: DEFAULT_TASK_SORT_DIRECTION,
    collapsed: [],
  };
}

/**
 * Fill in any missing fields so a view saved by an older build stays usable.
 * A view saved while "Me" was an assignee value moves it to the Relation to me
 * dimension, so a saved "Assigned to me" view keeps showing the same tasks.
 */
export function normalizeView(raw: Partial<TaskView> | null | undefined): TaskView | null {
  if (!raw || typeof raw !== 'object') return null;
  const base = defaultView();
  const assignees = Array.isArray(raw.assigneeFilter)
    ? raw.assigneeFilter.filter((id): id is string => typeof id === 'string')
    : [];
  const relations: TaskRelation[] = Array.isArray(raw.relationFilter)
    ? raw.relationFilter.filter(isTaskRelation)
    : [];
  // Values in one dimension are OR, dimensions AND. "Me" alone moves across
  // intact; "Me or haiku-bot" can't be said across two dimensions (it would
  // AND into nothing), so there "Me" is dropped and the agents stay.
  const onlyMe = assignees.length > 0 && assignees.every((id) => id === ASSIGNEE_ME);
  if (onlyMe && !relations.includes('assigned')) {
    relations.push('assigned');
  }
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : base.id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : base.name,
    mode: raw.mode === 'list' ? 'list' : 'board',
    projectFilter: normalizeProjectFilter(raw.projectFilter),
    labelFilter: Array.isArray(raw.labelFilter)
      ? raw.labelFilter.filter((id): id is string => typeof id === 'string')
      : [],
    assigneeFilter: assignees.filter((id) => id !== ASSIGNEE_ME),
    relationFilter: [...new Set(relations)],
    showSubTasks: raw.showSubTasks !== false,
    // Merge over defaults so a property added in a newer build inherits `true`
    // for views saved before it existed.
    properties: { ...DEFAULT_TASK_PROPERTIES, ...(raw.properties ?? {}) },
    sortBy: TASK_SORT_OPTIONS.some((o) => o.key === raw.sortBy)
      ? (raw.sortBy as TaskSortField)
      : base.sortBy,
    sortDirection: raw.sortDirection === 'desc' ? 'desc' : 'asc',
    collapsed: Array.isArray(raw.collapsed) ? (raw.collapsed as TaskStatus[]) : [],
  };
}

/** Load persisted views, always returning at least the default view. */
export function loadViews(): TaskView[] {
  const raw = getPref<unknown>(VIEWS_KEY);
  const list = Array.isArray(raw)
    ? raw.map((v) => normalizeView(v as Partial<TaskView>)).filter((v): v is TaskView => v !== null)
    : [];
  return list.length > 0 ? list : [defaultView()];
}

export function saveViews(views: TaskView[]): void {
  setPref(VIEWS_KEY, views);
}

export function loadActiveViewId(): string | null {
  return getPref<string>(ACTIVE_VIEW_KEY);
}

export function saveActiveViewId(id: string): void {
  setPref(ACTIVE_VIEW_KEY, id);
}

/** A fresh view seeded from an existing one (used by "New view" / Duplicate). */
export function cloneView(source: TaskView, name: string): TaskView {
  return {
    ...source,
    id: newId(),
    name,
    projectFilter: [...source.projectFilter],
    labelFilter: [...source.labelFilter],
    assigneeFilter: [...source.assigneeFilter],
    relationFilter: [...source.relationFilter],
    properties: { ...source.properties },
    collapsed: [...source.collapsed],
  };
}
