import { beforeEach, describe, expect, it, vi } from 'vitest';

const { callRpc, getInstanceDetail } = vi.hoisted(() => ({
  callRpc: vi.fn<(machineId: string, method: string, params: Record<string, unknown>) => Promise<unknown>>(),
  getInstanceDetail: vi.fn(),
}));

vi.mock('posthog-js', () => ({ default: { capture: vi.fn() } }));
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }));
vi.mock('@/lib/ws-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ws-client')>()),
  getWsClient: () => ({ callRpc, waitForEntity: async () => true }),
}));
vi.mock('@/lib/agent-instance-api', () => ({ getInstanceDetail }));
vi.mock('@/lib/use-agent-profiles', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/use-agent-profiles')>()),
  refreshAgentProfiles: vi.fn(),
}));

import { machineForAgent, prewarmAgent, startWithAgent } from '@/lib/agent-chat';
import type { AgentProfile, MachineSummary } from '@/lib/backend-api';
import { getMessageStore } from '@/lib/message-store';

const NOW = Date.parse('2026-01-01T12:00:00.000Z');

const machine = (id: string, online: boolean): MachineSummary => ({
  machine_id: id,
  recent_directories: [],
  last_heartbeat_at: online ? new Date(NOW).toISOString() : '2025-12-01T00:00:00.000Z',
});

const pick = (machines: MachineSummary[], preferred: string | null, local: string | null) =>
  machineForAgent({ default_machine_id: preferred }, machines, local, NOW)?.machine_id ?? null;

describe('machineForAgent', () => {
  const studio = machine('studio', true);
  const laptop = machine('laptop', true);
  const asleep = machine('asleep', false);

  it("goes to the agent's own computer, even one that is offline", () => {
    expect(pick([studio, laptop, asleep], 'asleep', 'laptop')).toBe('asleep');
  });

  it('else to this one, else to one that is online', () => {
    expect(pick([studio, laptop], null, 'laptop')).toBe('laptop');
    expect(pick([asleep, studio], 'gone', 'asleep')).toBe('studio');
    expect(pick([asleep], null, null)).toBe('asleep');
    expect(pick([], null, 'laptop')).toBeNull();
  });
});

describe('starting an agent early', () => {
  const scout: AgentProfile = {
    id: 'scout',
    name: 'Scout',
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
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
  const config = { agent: 'claude', model: 'claude-haiku-5-5', permission_mode: 'default' };
  const able = { ...machine('studio', true), metadata: { capabilities: ['prewarm'] } };

  beforeEach(() => {
    callRpc.mockReset();
    callRpc.mockResolvedValue({ error: 'not in a test' });
  });

  it.each([
    ['its chat', { beside: null, replaces: null }],
    ['a new chat in place of another', { beside: null, replaces: 'old-chat' }],
    ['a session beside its chat', { beside: '~/vicoa/agents/scout', replaces: null }],
  ])('asks for just what the send asks for: %s', async (_, where) => {
    prewarmAgent({ profile: scout, config, machine: able, ...where });
    await startWithAgent({
      profile: scout,
      config,
      machine: able,
      ...where,
      sendingKey: 'draft',
      send: { message: 'hello', files: [], taskIds: [] },
    });

    const [early, sent] = callRpc.mock.calls;
    expect([early[1], sent[1]]).toEqual(['prewarm-session', 'spawn-session']);
    expect(sent[2]).toEqual({ ...early[2], metadata: { ...Object(early[2].metadata), prompt: 'hello' } });
  });

  it('has the chat ready to open, with the message the computer is yet to post', async () => {
    const greeting = {
      id: 'greeting',
      content: "Hi, I'm Scout.",
      sender_type: 'agent',
      created_at: '2026-01-01T00:00:00.000Z',
      requires_user_input: false,
    };
    callRpc.mockResolvedValue({ agent_instance_id: 'chat' });
    getInstanceDetail.mockResolvedValue({ id: 'chat', status: 'ACTIVE', messages: [greeting] });
    const start = {
      profile: scout,
      config,
      machine: able,
      beside: null,
      replaces: null,
      sendingKey: 'draft',
      send: { message: 'hello', files: [], taskIds: [] },
    };

    await expect(startWithAgent(start)).resolves.toBe('chat');
    const shown = getMessageStore().getSnapshot('chat');
    expect(shown?.instance?.id).toBe('chat');
    expect(shown?.messages.map(({ content }) => content)).toEqual(["Hi, I'm Scout.", 'hello']);
  });

  it('leaves out a computer whose Vicoa is too old for it', () => {
    prewarmAgent({ profile: scout, config, machine: machine('old', true), beside: null, replaces: null });
    expect(callRpc).not.toHaveBeenCalled();
  });
});
