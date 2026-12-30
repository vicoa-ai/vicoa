import { describe, expect, it } from 'vitest';
import { AGENT_CATALOG_FALLBACK, agentById, reconcileAgainst, type CatalogAgent } from '@/lib/agent-catalog';
import { modeAfterSwitch, onAutoMode, startModes, takeoverModes } from './agent-modes';

function agent(id: string): CatalogAgent {
  const found = agentById(AGENT_CATALOG_FALLBACK, id);
  if (!found) throw new Error(`no agent ${id}`);
  return found;
}

describe('modeAfterSwitch', () => {
  it.each([
    ['claude', 'default', 'codex', 'ask'],
    ['claude', 'plan', 'codex', 'readOnly'],
    ['claude', 'acceptEdits', 'codex', 'ask'],
    ['claude', 'auto', 'codex', 'auto'],
    ['claude', 'bypassPermissions', 'codex', 'bypassPermissions'],
    ['codex', 'readOnly', 'claude', 'plan'],
    ['codex', 'default', 'claude', 'default'],
    ['codex', 'ask', 'claude', 'default'],
    ['claude', 'plan', 'opencode', 'plan'],
    ['claude', 'bypassPermissions', 'opencode', 'build'],
    ['claude', 'plan', 'cursor', 'plan'],
    ['cursor', 'ask', 'claude', 'plan'],
    ['gemini', 'autoEdit', 'claude', 'acceptEdits'],
  ])('%s on %s to %s gives %s', (from, mode, to, expected) => {
    expect(modeAfterSwitch({ agent: from, mode }, agent(to), undefined)).toBe(expected);
  });

  it('goes stricter when the model does not take the mode', () => {
    const picky: CatalogAgent = {
      id: 'picky',
      label: 'Picky',
      models: [{ id: 'big', label: 'Big', permission_modes: ['auto'] }, { id: 'small', label: 'Small' }],
      permission_modes: [
        { id: 'default', label: 'Ask' },
        { id: 'acceptEdits', label: 'Accept edits' },
        { id: 'auto', label: 'Auto', opt_in: true },
      ],
    };
    expect(takeoverModes(picky, 'small').map(({ id }) => id)).toEqual(['default', 'acceptEdits']);
    expect(modeAfterSwitch({ agent: 'claude', mode: 'auto' }, picky, 'small')).toBe('acceptEdits');
    expect(modeAfterSwitch({ agent: 'claude', mode: 'auto' }, picky, 'big')).toBe('auto');
  });

  it('treats a mode it does not know as one that asks', () => {
    expect(modeAfterSwitch({ agent: 'codex', mode: 'profile:mine' }, agent('claude'), undefined)).toBe('default');
    expect(modeAfterSwitch({ agent: 'claude' }, agent('codex'), undefined)).toBe('ask');
  });

  it('leaves an agent with modes of its own on its default', () => {
    const custom: CatalogAgent = {
      id: 'custom',
      label: 'Custom',
      models: null,
      permission_modes: [{ id: 'x', label: 'X' }, { id: 'y', label: 'Y', is_default: true }],
    };
    expect(modeAfterSwitch({ agent: 'claude', mode: 'plan' }, custom, undefined)).toBe('y');
    expect(modeAfterSwitch({ agent: 'claude', mode: 'plan' }, { ...custom, permission_modes: [] }, undefined)).toBeUndefined();
  });
});

describe('startModes', () => {
  it('offers only what the machine or the model is known to take', () => {
    const ids = (modes: { id: string }[]) => modes.map(({ id }) => id);
    expect(ids(takeoverModes(agent('codex'), undefined))).toContain('ask');
    expect(ids(startModes(agent('codex'), undefined))).not.toContain('ask');
    expect(ids(startModes(agent('opencode'), undefined))).toEqual(['build', 'plan']);
  });
});

describe('onAutoMode', () => {
  const codexOnANewMachine = {
    ...AGENT_CATALOG_FALLBACK,
    agents: AGENT_CATALOG_FALLBACK.agents.map((entry) => ({
      ...entry,
      permission_modes: entry.permission_modes?.map(({ opt_in: _, ...mode }) => mode),
    })),
  };

  it.each([
    ['claude', { permission_mode: 'bypassPermissions' }, { permission_mode: 'auto' }],
    ['codex', { permission_mode: 'readOnly' }, { permission_mode: 'auto' }],
    ['omp', { permission_mode: 'yolo' }, { permission_mode: 'default' }],
    ['opencode', { opencode_mode: 'plan' }, { opencode_mode: 'build' }],
  ])('%s, last used with %o, starts with %o', (id, lastUsed, expected) => {
    expect(reconcileAgainst(onAutoMode({ agent: id, ...lastUsed }), codexOnANewMachine)).toMatchObject(expected);
  });
});
