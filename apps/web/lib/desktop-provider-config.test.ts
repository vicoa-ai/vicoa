import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ACP_BUILTIN_AGENTS,
  PROVIDER_CONFIG_CAPABILITY,
  canProbeProvider,
  failedCheckStage,
  machineSupportsProviderConfig,
  readAgentLabels,
} from './desktop-provider-config';

describe('machineSupportsProviderConfig', () => {
  it('is true only when the daemon advertises the capability', () => {
    expect(
      machineSupportsProviderConfig({ metadata: { capabilities: ['agent-scan', PROVIDER_CONFIG_CAPABILITY] } }),
    ).toBe(true);
    // An old daemon: never offer an Add that would fail `no_handler`.
    expect(machineSupportsProviderConfig({ metadata: { capabilities: ['agent-scan'] } })).toBe(false);
    expect(machineSupportsProviderConfig({ metadata: null })).toBe(false);
    expect(machineSupportsProviderConfig(null)).toBe(false);
  });

  it('reads the WS `machine_metadata` shape too', () => {
    expect(
      machineSupportsProviderConfig({
        metadata: null,
        machine_metadata: { capabilities: [PROVIDER_CONFIG_CAPABILITY] },
      }),
    ).toBe(true);
  });
});

describe('canProbeProvider', () => {
  it('knows the same built-in ACP agents as the daemon', () => {
    const source = readFileSync(
      join(process.cwd(), '../../backend/src/integrations/headless/generic_acp.py'),
      'utf8',
    );
    const daemonIds = [...source.matchAll(/^    "([a-z0-9-]+)": GenericAgentSpec\(/gm)].map((m) => m[1]);
    expect([...ACP_BUILTIN_AGENTS].sort()).toEqual(daemonIds.sort());
  });

  it('offers Check for agents that speak ACP', () => {
    expect(canProbeProvider({ id: 'gemini', source: 'builtin' })).toBe(true);
    expect(canProbeProvider({ id: 'goose', source: 'config' })).toBe(true);
  });

  it.each(['claude', 'codex', 'opencode', 'pi', 'omp', 'antigravity'])(
    'does not for %s, which the daemon cannot probe',
    (id) => {
      expect(canProbeProvider({ id, source: 'builtin' })).toBe(false);
    },
  );
});

describe('readAgentLabels', () => {
  it('keeps only non-empty string labels', () => {
    expect(
      readAgentLabels({
        metadata: { agent_labels: { goose: 'Goose', cline: '', kimi: 7, cursor: null } },
      }),
    ).toEqual({ goose: 'Goose' });
  });

  it('is empty for an old daemon that does not publish labels', () => {
    expect(readAgentLabels({ metadata: { available_agents: { claude: true } } })).toEqual({});
    expect(readAgentLabels({ metadata: { agent_labels: ['nope'] } })).toEqual({});
  });
});

describe('failedCheckStage', () => {
  it('names the stage a failed check stopped at', () => {
    expect(failedCheckStage({ stage: 'initialize' })).toBe("Didn't answer the ACP handshake");
    expect(failedCheckStage({ stage: 'session_new' })).toBe("Couldn't open a session");
    expect(failedCheckStage({})).toBe('Failed');
  });
});
