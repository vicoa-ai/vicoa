import { describe, expect, it } from 'vitest';
import type { AgentCatalog } from '@/lib/agent-catalog';
import type { MachineSummary } from '@/lib/backend-api';
import { agentRun, machineAgents, machineCatalog } from './machine-agents';

const base: AgentCatalog = {
  version: '',
  min_cli_version: '',
  min_client_version: '',
  agents: [
    { id: 'claude', label: 'Claude Code', models: [{ id: 'opus', label: 'Opus', is_default: true }] },
    { id: 'codex', label: 'Codex', models: [{ id: 'gpt', label: 'GPT', is_default: true }] },
  ],
};

function machine(metadata: Record<string, unknown>): MachineSummary {
  return { machine_id: 'm', metadata, display_name: null, hostname: null, platform: null, home_dir: null, last_heartbeat_at: null, recent_directories: [] };
}

describe('machineAgents', () => {
  const lists = { models: { qwen: [{ id: 'q', label: 'Q' }], gone: [{ id: 'g', label: 'G' }] }, modes: {} };

  it('splits what the machine has from what it lacks', () => {
    const mac = machine({ available_agents: { claude: true, codex: false, qwen: true, 'my-agent': true }, agent_labels: { qwen: 'Qwen Code' } });
    const { installed, missing } = machineAgents(base, machineCatalog(base, mac, lists), mac);
    expect(installed).toEqual([
      { id: 'claude', label: 'Claude Code' },
      { id: 'qwen', label: 'Qwen Code' },
      { id: 'my-agent', label: 'My Agent' },
    ]);
    expect(missing).toEqual([{ id: 'codex', label: 'Codex' }]);
  });

  it('blocks nothing on a machine that does not report its agents', () => {
    expect(machineAgents(base, base, machine({})).missing).toEqual([]);
  });
});

describe('agentRun', () => {
  it('uses what the agent was last used with while the list has it', () => {
    const entry = { id: 'claude', label: 'Claude Code' };
    expect(agentRun(base, entry, { agent: 'claude', model: 'fable' }, true).model).toBe('opus');
    expect(agentRun(base, entry, { agent: 'claude', model: 'fable' }, false).model).toBe('fable');
  });

  it('has no models for an agent nobody knows', () => {
    expect(agentRun(base, { id: 'x', label: 'X' }, undefined, true)).toMatchObject({ id: 'x', models: [], model: null });
  });
});
