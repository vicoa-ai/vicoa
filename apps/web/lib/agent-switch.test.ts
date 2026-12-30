import { describe, expect, it } from 'vitest';
import type { AgentCatalog, CatalogAgent } from '@/lib/agent-catalog';
import { configAfterPick, pickForOtherAgent, pickForRunningAgent, settingsForAgent, withModeOf } from './agent-switch';

const codex: CatalogAgent = {
  id: 'codex',
  label: 'Codex',
  live_permission_modes: true,
  reasoning_efforts: [
    { id: 'low', label: 'Low' },
    { id: 'medium', label: 'Medium', is_default: true },
    { id: 'high', label: 'High' },
  ],
  permission_modes: [
    { id: 'default', label: 'Default', is_default: true },
    { id: 'ask', label: 'Ask' },
    { id: 'bypassPermissions', label: 'Full Access' },
  ],
  models: [
    { id: 'gpt', label: 'GPT', is_default: true },
    { id: 'gpt-mini', label: 'GPT Mini', efforts: ['low', 'medium'] },
  ],
};
const catalog: AgentCatalog = { version: '', min_cli_version: '', min_client_version: '', agents: [codex] };
const switchingFrom = { agent: 'claude', model: 'opus', effort: 'high', mode: 'default' };
const start = { catalog, listsSettled: true, left: undefined, lastUsed: undefined, switchingFrom };

describe('settingsForAgent', () => {
  it('starts on what a new session would', () => {
    expect(settingsForAgent('codex', start)).toEqual({ agent: 'codex', model: 'gpt', effort: 'medium', mode: 'ask' });
    const lastUsed = { agent: 'codex', model: 'gpt-mini', reasoning_effort: 'low', permission_mode: 'bypassPermissions' };
    expect(settingsForAgent('codex', { ...start, lastUsed })).toEqual({
      agent: 'codex',
      model: 'gpt-mini',
      effort: 'low',
      mode: 'ask',
    });
  });

  it('goes back to what it ran with in this chat', () => {
    const left = { settings: { agent: 'codex', model: 'gpt-mini', effort: 'low', mode: 'default' }, modeAfter: 'default' };
    expect(settingsForAgent('codex', { ...start, left })).toEqual(left.settings);
  });

  it('does not bring back a mode the user has moved away from since', () => {
    const left = {
      settings: { agent: 'codex', model: 'gpt', effort: 'low', mode: 'bypassPermissions' },
      modeAfter: 'bypassPermissions',
    };
    expect(settingsForAgent('codex', { ...start, left }).mode).toBe('ask');
  });
});

describe('pickForOtherAgent', () => {
  const picked = { agent: 'codex', model: 'gpt', effort: 'high', mode: 'ask' };

  it('moves the effort to one the new model takes', () => {
    expect(pickForOtherAgent(picked, { model: 'gpt-mini' }, codex)).toEqual({ ...picked, model: 'gpt-mini', effort: 'medium' });
  });

  it('gives a model without an effort its default one', () => {
    expect(pickForOtherAgent({ agent: 'codex', model: 'gpt', mode: 'ask' }, {}, codex)).toEqual({ ...picked, effort: 'medium' });
  });
});

describe('pickForRunningAgent', () => {
  it('changes nothing until something is picked', () => {
    const runs = { agent: 'codex', model: 'gpt-mini', effort: 'high' };
    expect(pickForRunningAgent(runs, {}, codex)).toEqual(runs);
    expect(pickForRunningAgent({ ...runs, model: 'gpt' }, { model: 'gpt-mini' }, codex).effort).toBe('medium');
  });
});

describe('withModeOf', () => {
  const opencode: CatalogAgent = {
    id: 'opencode',
    label: 'OpenCode',
    models: [],
    modes: [
      { id: 'build', label: 'Build', is_default: true },
      { id: 'plan', label: 'Plan' },
    ],
  };
  const both: AgentCatalog = { ...catalog, agents: [codex, opencode] };

  it('lends the mode to an agent that has its own names for it', () => {
    const own = { agent: 'codex', model: 'gpt-mini', permission_mode: 'bypassPermissions' };
    expect(withModeOf(own, { agent: 'claude', permission_mode: 'default' }, both)).toEqual({ ...own, permission_mode: 'ask' });
    expect(withModeOf({ agent: 'opencode' }, { agent: 'claude', permission_mode: 'plan' }, both)).toEqual({
      agent: 'opencode',
      opencode_mode: 'plan',
    });
    expect(withModeOf(own, { agent: 'opencode', opencode_mode: 'build' }, both).permission_mode).toBe('ask');
  });

  it('leaves an agent it does not know alone', () => {
    expect(withModeOf({ agent: 'other' }, { agent: 'claude', permission_mode: 'plan' }, both)).toEqual({ agent: 'other' });
  });
});

describe('configAfterPick', () => {
  const running = { agent: 'codex', model: 'gpt', reasoning_effort: 'high', permission_mode: 'ask' };

  it('changes only what was picked', () => {
    const options = { catalog, lastUsed: { codex: { agent: 'codex', model: 'gpt-mini' } } };
    expect(configAfterPick(running, { agentId: 'codex', effort: 'low' }, options)).toEqual({
      ...running,
      reasoning_effort: 'low',
    });
    expect(configAfterPick(running, { agentId: 'codex', effort: '' }, options).reasoning_effort).toBeUndefined();
  });

  it('starts another agent as it was last used, and no freer than before', () => {
    const lastUsed = { codex: { agent: 'codex', model: 'gpt-mini', permission_mode: 'bypassPermissions' } };
    const claude = { agent: 'claude', model: 'opus', permission_mode: 'default' };
    const next = configAfterPick(claude, { agentId: 'codex' }, { catalog, lastUsed });
    expect(next).toEqual({ agent: 'codex', model: 'gpt-mini', permission_mode: 'ask' });
    expect(configAfterPick(claude, { agentId: 'codex', model: 'gpt' }, { catalog, lastUsed }).model).toBe('gpt');
  });
});
