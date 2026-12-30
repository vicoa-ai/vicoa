import { describe, expect, it } from 'vitest';
import type { InstanceBody } from '@/lib/ws-client';
import { agentChanged, bodyToInstancePatch } from './use-ws-stream';

function body(extra: Partial<InstanceBody> = {}): InstanceBody {
  return {
    t: 'instance-update',
    id: 's-1',
    user_agent_id: 'a-1',
    status: 'ACTIVE',
    name: null,
    project: '~/src/app',
    home_dir: '/Users/t',
    started_at: null,
    ended_at: null,
    last_heartbeat_at: null,
    instance_metadata: null,
    has_git_changes: false,
    updated_at: '2026-10-07T00:00:00Z',
    ...extra,
  };
}

describe('bodyToInstancePatch — project_id', () => {
  it('carries the project a session was filed under, so the row regroups live', () => {
    expect(bodyToInstancePatch(body({ project_id: 'p-2' })).project_id).toBe('p-2');
  });

  it('carries an explicit null (moved to No project)', () => {
    const patch = bodyToInstancePatch(body({ project_id: null }));
    expect('project_id' in patch).toBe(true);
    expect(patch.project_id).toBeNull();
  });

  it("leaves the row's project alone when an older server sends none", () => {
    expect('project_id' in bodyToInstancePatch(body())).toBe(false);
  });
});

describe('agentChanged', () => {
  const row = { agent_type_id: 'a-1' };

  it('is true only when the frame names another agent', () => {
    expect(agentChanged(row, { agent_type_id: 'a-2' })).toBe(true);
    expect(agentChanged(row, { agent_type_id: 'a-1' })).toBe(false);
    expect(agentChanged(row, {})).toBe(false);
  });
});

describe('bodyToInstancePatch — agent_profile_id', () => {
  it('carries the agent, which a session gets once it is up', () => {
    expect(bodyToInstancePatch(body({ agent_profile_id: 'scout' })).agent_profile_id).toBe('scout');
    expect('agent_profile_id' in bodyToInstancePatch(body())).toBe(false);
  });
});
