import { describe, expect, it } from 'vitest';
import { AGENT_CATALOG_FALLBACK } from '@/lib/agent-catalog';
import {
  CLAUDE_CODE_COMMANDS,
  CODEX_COMMANDS,
  OPENCODE_COMMANDS,
  getDefaultCommands,
} from '@/lib/constants/slash-commands';
import { commandAgentId } from './command-agent';

describe('commandAgentId', () => {
  it("uses the session's configured agent, whatever its display name says", () => {
    expect(commandAgentId('copilot', 'Copilot CLI')).toBe('copilot');
    expect(commandAgentId(' OMP ', 'My coding agent')).toBe('omp');
    expect(commandAgentId('opencode', 'OpenCode')).toBe('opencode');
    expect(commandAgentId('codex', 'Codex')).toBe('codex');
    expect(commandAgentId('claude', 'Claude Code')).toBe('claude');
  });

  it("keeps a user-defined provider apart from the agent it is named after", () => {
    expect(commandAgentId('my-claude', 'Claude (work)')).toBe('my-claude');
    expect(getDefaultCommands('my-claude')).toEqual([]);
  });

  it.each([
    ['Claude Code', 'claude'],
    ['Codex', 'codex'],
    ['OpenCode', 'opencode'],
    ['Copilot CLI', 'copilot'],
    ['Gemini CLI', 'gemini'],
    ['Kimi CLI', 'kimi'],
    ['Cursor', 'cursor'],
    ['Hermes', 'hermes'],
    ['Pi', 'pi'],
    ['Oh My Pi', 'omp'],
    ['claude code (laptop)', 'claude'],
  ])('resolves %s without a config to %s', (name, id) => {
    expect(commandAgentId(undefined, name)).toBe(id);
    expect(commandAgentId('', name)).toBe(id);
  });

  it('never turns an unknown agent into Claude', () => {
    expect(commandAgentId(null, 'Spicy Agent')).toBe('spicyagent');
    expect(commandAgentId(null, null)).toBe('');
    expect(getDefaultCommands('spicyagent')).toEqual([]);
    expect(getDefaultCommands('')).toEqual([]);
  });
});

describe('getDefaultCommands', () => {
  it('has a built-in list for Claude, Codex and OpenCode only', () => {
    const lists = Object.fromEntries(
      AGENT_CATALOG_FALLBACK.agents
        .map(({ id }) => [id, getDefaultCommands(id)] as const)
        .filter(([, commands]) => commands.length > 0),
    );
    expect(lists).toEqual({ claude: CLAUDE_CODE_COMMANDS, codex: CODEX_COMMANDS, opencode: OPENCODE_COMMANDS });
  });
});
