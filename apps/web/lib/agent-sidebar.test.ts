import { describe, expect, it } from 'vitest';

import { placeUnderAgent, splitAgentSessions } from '@/lib/agent-sidebar';
import type { AgentInstanceResponse, AgentProfile } from '@/lib/backend-api';

function agent(id: string, over: Partial<AgentProfile> = {}): AgentProfile {
  return {
    id,
    name: id,
    description: null,
    avatar_image_uri: null,
    avatar_source: null,
    color: null,
    emoji: null,
    agent: 'claude',
    config: {},
    system_prompt: null,
    default_machine_id: null,
    default_project_id: null,
    max_concurrent_sessions: 5,
    position: 0,
    is_archived: false,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    chat_session_id: `${id}-chat`,
    home: `~/vicoa/agents/${id}`,
    ...over,
  };
}

function session(id: string, over: Partial<AgentInstanceResponse> = {}): AgentInstanceResponse {
  return {
    id,
    agent_type_id: 't',
    agent_type_name: 'claude',
    name: id,
    status: 'ACTIVE',
    started_at: '2026-01-01T00:00:00.000Z',
    ended_at: null,
    latest_message: null,
    latest_message_at: null,
    project: '~/code/shop',
    home_dir: '/Users/ada',
    ...over,
  };
}

const chat = session('scout-chat', { agent_profile_id: 'scout', project: '/Users/ada/vicoa/agents/scout' });
const startedBy = (starter: string) => ({ instance_metadata: { started_by_session_id: starter } });
const ids = (sessions: readonly AgentInstanceResponse[]) => sessions.map((s) => s.id);

describe('splitAgentSessions', () => {
  it('lists what an agent started under it, and keeps it in its workspace too', () => {
    const { agents, workspaces, drawnUnderAgent } = splitAgentSessions(
      [
        chat,
        session('later', { ...startedBy('scout-chat'), started_at: '2026-01-03T00:00:00.000Z' }),
        session('first', startedBy('scout-chat')),
        session('in turn', { ...startedBy('first'), started_at: '2026-01-02T00:00:00.000Z' }),
        session('mine'),
      ],
      [agent('scout'), agent('docs')],
    );
    expect(agents.map((row) => row.chat?.id)).toEqual(['scout-chat', undefined]);
    expect(ids(agents[0].sessions)).toEqual(['first', 'in turn', 'later']);
    expect(agents[1].sessions).toEqual([]);
    expect(ids(workspaces)).toEqual(['later', 'first', 'in turn', 'mine']);
    expect(drawnUnderAgent).toEqual(new Set(['first', 'in turn', 'later']));
  });

  it('lists another session in the folder of the agent under it alone', () => {
    const beside = session('beside', { agent_profile_id: 'scout', project: '~/vicoa/agents/scout' });
    const { agents, workspaces } = splitAgentSessions(
      [chat, beside, session('from beside', startedBy('beside'))],
      [agent('scout')],
    );
    expect(new Set(ids(agents[0].sessions))).toEqual(new Set(['beside', 'from beside']));
    expect(ids(workspaces)).toEqual(['from beside']);
  });

  it('leaves a session the user opened with the agent in a project where it is', () => {
    const { agents, workspaces } = splitAgentSessions(
      [chat, session('mine', { agent_profile_id: 'scout' })],
      [agent('scout')],
    );
    expect(agents[0].sessions).toEqual([]);
    expect(ids(workspaces)).toEqual(['mine']);
  });

  it('drops closed sessions from under the agent', () => {
    const { agents, workspaces } = splitAgentSessions(
      [
        chat,
        session('old side', { agent_profile_id: 'scout', project: '~/vicoa/agents/scout', status: 'COMPLETED' }),
        session('done', { ...startedBy('scout-chat'), status: 'COMPLETED' }),
      ],
      [agent('scout')],
    );
    expect(agents[0].sessions).toEqual([]);
    expect(ids(workspaces)).toEqual(['done']);
  });

  it('keeps a pinned session, and what it started, out of the agent', () => {
    const { agents, workspaces, drawnUnderAgent } = splitAgentSessions(
      [
        chat,
        session('pinned', { ...startedBy('scout-chat'), pinned_at: '2026-01-02T00:00:00.000Z' }),
        session('below pinned', startedBy('pinned')),
      ],
      [agent('scout')],
    );
    expect(agents[0].sessions).toEqual([]);
    expect(ids(workspaces)).toEqual(['pinned', 'below pinned']);
    expect(drawnUnderAgent.size).toBe(0);
  });

  it('shows the folder of an agent that is gone among the workspaces', () => {
    const { workspaces } = splitAgentSessions([chat], [agent('docs')]);
    expect(ids(workspaces)).toEqual(['scout-chat']);
  });

  it('shows no agent folder as a workspace while the agents load', () => {
    const { agents, workspaces } = splitAgentSessions([chat, session('mine')], null);
    expect(agents).toEqual([]);
    expect(ids(workspaces)).toEqual(['mine']);
  });

  it('finds the sessions of a chat that is not loaded', () => {
    const { agents } = splitAgentSessions([session('first', startedBy('scout-chat'))], [agent('scout')]);
    expect(agents[0].chat).toBeNull();
    expect(ids(agents[0].sessions)).toEqual(['first']);
  });
});

describe('placeUnderAgent', () => {
  const projects = new Map([['p1', { name: 'Checkout' }]]);
  const place = (over: Partial<AgentInstanceResponse>) => placeUnderAgent(session('s', over), projects);

  it('names the project, else the folder', () => {
    expect(place({ project_id: 'p1', project: '~/code/checkout-web' })).toBe('Checkout');
    expect(place({ project_id: 'gone', project: '~/code/checkout-web' })).toBe('checkout-web');
    expect(place({ project: null })).toBeNull();
  });

  it("has nothing to say about the agent's own folder", () => {
    expect(place({ project: '~/vicoa/agents/scout' })).toBeNull();
  });
});
