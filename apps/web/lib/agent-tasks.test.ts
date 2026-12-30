import { describe, expect, it } from 'vitest';

import { standingTasks, taskStanding } from '@/lib/agent-tasks';
import type { PrincipalResponse, TaskDispatchSummary, TaskResponse } from '@/lib/backend-api';

const ME = 'me';

function person(id: string): PrincipalResponse {
  return { type: 'user', id, name: id, avatar_image_uri: null, emoji: null, updated_at: null };
}

function dispatch(over: Partial<TaskDispatchSummary>): TaskDispatchSummary {
  return {
    id: 'd',
    agent_profile_id: 'hazel',
    mode: 'ownership',
    trigger: 'assigned',
    state: 'started',
    detail: null,
    agent_instance_id: 's',
    session_status: 'AWAITING_INPUT',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...over,
  };
}

function task(over: Partial<TaskResponse>): TaskResponse {
  return {
    id: 't',
    project_id: null,
    number: null,
    identifier: null,
    title: 't',
    description: null,
    status: 'in_progress',
    priority: 'none',
    position: 0,
    parent_task_id: null,
    parent_title: null,
    assignee_type: 'agent',
    assignee_id: 'hazel',
    assignee: null,
    labels: [],
    start_date: null,
    due_date: null,
    created_in_instance_id: null,
    assigned_by: person(ME),
    open_questions: [],
    dispatch: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...over,
  };
}

function asks(id: string): Partial<TaskResponse> {
  const asked = { comment_id: 'c', addressee: person(id), asked_by: person('hazel'), asked_at: '' };
  return { open_questions: [asked] };
}

describe('taskStanding', () => {
  it.each([
    ['asks me', asks(ME), 'waiting'],
    ['asks me while it works on', { ...asks(ME), dispatch: dispatch({ session_status: 'ACTIVE' }) }, 'waiting'],
    ['asks someone else', asks('ada'), 'in_progress'],
    ['is in review', { status: 'in_review' }, 'waiting'],
    ['is in review for someone else', { status: 'in_review', assigned_by: person('ada') }, null],
    ['is worked on again after a review', { status: 'in_review', dispatch: dispatch({ session_status: 'ACTIVE' }) }, 'in_progress'],
    ['is queued again after a review', { status: 'in_review', dispatch: dispatch({ state: 'queued' }) }, null],
    ["couldn't be started", { status: 'todo', dispatch: dispatch({ state: 'failed' }) }, 'waiting'],
    ['is at work', {}, 'in_progress'],
    ['waits its turn', { status: 'todo', dispatch: dispatch({ state: 'queued' }) }, null],
    ['is not started', { status: 'backlog' }, null],
    ['is done, whatever it once asked', { status: 'done', ...asks(ME) }, null],
  ] satisfies [string, Partial<TaskResponse>, string | null][])('of one that %s', (_, over, standing) => {
    expect(taskStanding(task(over), ME)).toBe(standing);
  });
});

describe('standingTasks', () => {
  it('lists what waits on me first, each part newest first', () => {
    const rows = standingTasks(
      [
        task({ id: 'old-work', updated_at: '2026-01-01T00:00:00Z' }),
        task({ id: 'new-work', updated_at: '2026-01-04T00:00:00Z' }),
        task({ id: 'old-review', status: 'in_review', updated_at: '2026-01-02T00:00:00Z' }),
        task({ id: 'new-review', status: 'in_review', updated_at: '2026-01-03T00:00:00Z' }),
        task({ id: 'later', status: 'todo' }),
      ],
      ME,
    );
    expect(rows.map((row) => row.task.id)).toEqual(['new-review', 'old-review', 'new-work', 'old-work']);
  });
});
