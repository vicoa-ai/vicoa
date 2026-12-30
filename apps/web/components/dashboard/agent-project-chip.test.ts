import { describe, expect, it } from 'vitest';

import type { ProjectResponse } from '@/lib/backend-api';
import { agentProjects } from './agent-project-chip';

function project(id: string, machineIds: string[], extra: Partial<ProjectResponse> = {}): ProjectResponse {
  return {
    id,
    name: id,
    key: null,
    git_remote_url: null,
    color: null,
    icon: null,
    icon_image_uri: null,
    icon_source: null,
    is_inbox: false,
    is_archived: false,
    archived_at: null,
    directories: machineIds.map((machine_id) => ({ machine_id, machine_name: null, local_path: `/code/${id}` })),
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    role: 'owner',
    scopes: ['tasks', 'sessions'],
    ...extra,
  };
}

const projects = [
  project('site', ['laptop']),
  project('api', ['laptop', 'studio']),
  project('ideas', []),
  project('old', ['laptop'], { is_archived: true }),
  project('theirs', ['laptop'], { role: 'viewer', followed: true }),
  project('crew', [], { team_id: 'team', followed: true }),
];

const offered = (teamId: string | null, machineId: string | null) =>
  agentProjects(projects, { teamId, machineId }).map(({ id }) => id);

describe('agentProjects', () => {
  it("lists the projects with a folder on the agent's computer", () => {
    expect(offered(null, 'laptop')).toEqual(['site', 'api']);
    expect(offered(null, 'studio')).toEqual(['api']);
    expect(offered(null, 'new-computer')).toEqual([]);
  });

  it('or on any, for one that has no computer of its own', () => {
    expect(offered(null, null)).toEqual(['site', 'api']);
  });

  it("lists the team's own for its agent, wherever they are", () => {
    expect(offered('team', null)).toEqual(['crew']);
  });
});
