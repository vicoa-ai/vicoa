import { describe, expect, it } from 'vitest';

import type { AgentCatalog } from '@/lib/agent-catalog';
import { configAfterPick, savedAgentConfig, storedConfig } from './run-config';

const efforts = [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium', is_default: true }, { id: 'high', label: 'High' }];
const catalog: AgentCatalog = {
  version: '',
  min_cli_version: '',
  min_client_version: '',
  agents: [
    {
      id: 'claude',
      label: 'Claude Code',
      models: [
        { id: 'opus', label: 'Opus', is_default: true, thinking_efforts: ['max'], permission_modes: ['auto'] },
        { id: 'haiku', label: 'Haiku' },
      ],
      thinking_efforts: [...efforts, { id: 'max', label: 'Max', opt_in: true }],
      permission_modes: [{ id: 'default', label: 'Ask', is_default: true }, { id: 'auto', label: 'Auto', opt_in: true }],
    },
    {
      id: 'codex',
      label: 'Codex',
      models: [{ id: 'gpt', label: 'GPT', is_default: true }, { id: 'gpt-mini', label: 'GPT mini' }],
      reasoning_efforts: efforts,
    },
  ],
};
const loaded = { keepUnlistedModel: false };
const claude = { agent: 'claude', model: 'opus', thinking_effort: 'max', permission_mode: 'auto' };

describe('configAfterPick', () => {
  it('changes only what was picked', () => {
    expect(configAfterPick(claude, { agentId: 'claude', effort: 'low' }, catalog, loaded)).toEqual({ ...claude, thinking_effort: 'low' });
  });

  it('drops an effort and a mode the picked model does not take', () => {
    expect(configAfterPick(claude, { agentId: 'claude', model: 'haiku' }, catalog, loaded)).toEqual({
      agent: 'claude',
      model: 'haiku',
      thinking_effort: 'medium',
      permission_mode: 'default',
    });
  });

  it('starts another agent on its defaults, or on what it was left with', () => {
    expect(configAfterPick(undefined, { agentId: 'codex' }, catalog, loaded)).toEqual({ agent: 'codex', model: 'gpt', reasoning_effort: 'medium' });
    const left = { agent: 'codex', model: 'gpt-mini', reasoning_effort: 'high' };
    expect(configAfterPick(left, { agentId: 'codex' }, catalog, loaded)).toEqual(left);
    expect(configAfterPick(left, { agentId: 'codex', model: 'gpt' }, catalog, loaded)).toEqual({ ...left, model: 'gpt' });
  });

  it('keeps a model the machine may still list', () => {
    const own = { agent: 'claude', model: 'my-model' };
    expect(configAfterPick(own, { agentId: 'claude' }, catalog, { keepUnlistedModel: true }).model).toBe('my-model');
    expect(configAfterPick(own, { agentId: 'claude' }, catalog, loaded).model).toBe('opus');
  });
});

describe('storedConfig', () => {
  it('keeps an effort no list here names', () => {
    expect(storedConfig({ agent: 'codex', model: 'gpt', reasoning_effort: 'max' })).toEqual({ agent: 'codex', model: 'gpt', reasoning_effort: 'max' });
  });
});

describe('savedAgentConfig', () => {
  it('takes the settings it knows, on the agent the profile names', () => {
    expect(savedAgentConfig({ agent: 'codex', config: { agent: 'claude', model: 'gpt', reasoning_effort: 3, extra: 'x' } })).toEqual({
      agent: 'codex',
      model: 'gpt',
    });
  });
});
