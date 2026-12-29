import { describe, expect, it } from 'vitest';

import { AGENT_CATALOG_FALLBACK, type AcpCatalogEntry, type AgentCatalog } from './agent-catalog';
import type { MachineSummary } from './backend-api';
import type { AgentStatus } from './desktop-provider-config';
import {
  addableProviders,
  installTarget,
  isAgentStatusBusy,
  machineProviders,
  pickMachine,
  providerSummary,
  providersSettingsHref,
  withMachineAgents,
} from './provider-settings';

const cline: AcpCatalogEntry = {
  id: 'cline',
  label: 'Cline',
  description: 'Coding agent',
  command: ['npx', '-y', 'cline', '--acp'],
  install_url: 'https://cline.bot/cli',
};
const goose: AcpCatalogEntry = {
  id: 'goose',
  label: 'goose',
  description: 'Runs on your computer',
  command: ['goose', 'acp'],
  install_url: 'https://example.com/goose',
};
const catalog: AgentCatalog = { ...AGENT_CATALOG_FALLBACK, acp_catalog: [cline, goose] };

function machine(
  id: string,
  available: Record<string, boolean> | undefined,
  labels: Record<string, string> = {},
  heartbeat: string | null = null,
): MachineSummary {
  return {
    machine_id: id,
    recent_directories: [],
    last_heartbeat_at: heartbeat,
    metadata: { ...(available && { available_agents: available }), agent_labels: labels },
  };
}

describe('machineProviders', () => {
  it('lists installed providers, then added ones without a CLI, then the other built-ins', () => {
    const list = machineProviders(catalog, machine('a', { codex: true, claude: false, goose: false, cline: true }), {});
    expect(list?.slice(0, 3).map((p) => [p.id, p.installed])).toEqual([
      ['codex', true],
      ['cline', true],
      ['goose', false],
    ]);
    expect(list?.slice(3).every((p) => p.source === 'builtin' && !p.installed)).toBe(true);
    expect(list).toHaveLength(catalog.agents.length + 2);
  });

  it('is null for a machine that never reported its agents', () => {
    expect(machineProviders(catalog, machine('a', undefined), {})).toBeNull();
  });

  it('keeps a provider whose catalog entry was taken out, by the name the machine gives it', () => {
    const list = machineProviders(
      catalog,
      machine('a', { 'agoragentic-acp': true }, { 'agoragentic-acp': 'Agoragentic' }),
      {},
    );
    expect(list?.[0]).toMatchObject({ label: 'Agoragentic', source: 'config', installed: true, entry: undefined });
  });

  it("leaves out hidden models and the agent's own default", () => {
    const list = machineProviders(catalog, machine('a', { claude: true }), {
      claude: [
        { id: 'default', label: 'Default' },
        { id: 'opus', label: 'Opus' },
        { id: 'old', label: 'Old', hidden: true },
      ],
    });
    expect(list?.[0].models.map((m) => m.id)).toEqual(['opus']);
  });
});

describe('providerSummary', () => {
  const model = (id: string) => ({ id, label: id });

  const text = (count: number, status?: AgentStatus) =>
    providerSummary({ installed: true, models: Array.from({ length: count }, (_, i) => model(String(i))) }, status).text;

  it('says what is known: installed, then its models, then its version', () => {
    expect(providerSummary({ installed: false, models: [model('a')] }, undefined)).toEqual({ text: 'Not installed' });
    expect(text(0)).toBe('Installed');
    expect(text(1)).toBe('Ready · 1 model');
    expect(text(0, { check: { ok: true } })).toBe('Ready');
    expect(text(2, { version: '0.176.0' })).toBe('0.176.0 · 2 models');
    expect(text(0, { check: { ok: true, version: '0.20.1' } })).toBe('0.20.1');
    expect(text(2, { version: '0.176.0', latest: '0.180.0' })).toBe('0.176.0 · 2 models · Update available');
  });

  it('leads with what is happening, then with what is wrong', () => {
    const failed = { check: { ok: false, auth_required: true } };
    expect(text(2, { ...failed, update: { phase: 'running', output: '' } })).toBe('Updating');
    expect(text(2, { check: { running: true } })).toBe('Checking');
    expect(providerSummary({ installed: true, models: [] }, failed)).toEqual({
      text: 'Sign in needed',
      attention: true,
    });
    expect(text(2, { check: { ok: false } })).toBe('Check failed');
    expect(providerSummary({ installed: true, models: [model('a')] }, { version: '2.1.0', signed_in: false })).toEqual({
      text: 'Sign in needed',
      attention: true,
    });
    expect(text(1, { version: '2.1.0', signed_in: true })).toBe('2.1.0 · 1 model');
  });
});

describe('isAgentStatusBusy', () => {
  it('is true while a check or an update runs', () => {
    expect(isAgentStatusBusy(undefined)).toBe(false);
    expect(isAgentStatusBusy({ codex: { version: '1.0.0', check: { ok: true } } })).toBe(false);
    expect(isAgentStatusBusy({ codex: {}, gemini: { check: { running: true } } })).toBe(true);
    expect(isAgentStatusBusy({ codex: { update: { phase: 'running', output: '' } } })).toBe(true);
    expect(isAgentStatusBusy({ codex: { update: { phase: 'done', output: '' } } })).toBe(false);
  });
});

describe('addableProviders', () => {
  it("offers what isn't in the machine's config, whether or not its CLI was found", () => {
    const ids = (m: MachineSummary, search = '') => addableProviders(catalog, m, search).map((e) => e.id);
    expect(ids(machine('a', {}))).toEqual(['cline', 'goose']);
    expect(ids(machine('a', { cline: false }))).toEqual(['goose']);
    expect(ids(machine('a', {}), ' YOUR computer ')).toEqual(['goose']);
  });
});

describe('pickMachine', () => {
  const offline = machine('offline', {});
  const online = machine('online', {}, {}, new Date().toISOString());

  it('takes the first preferred machine that still exists, else one that is online', () => {
    expect(pickMachine([offline, online], ['gone', 'offline'])?.machine_id).toBe('offline');
    expect(pickMachine([offline, online], [null])?.machine_id).toBe('online');
    expect(pickMachine([offline], [])?.machine_id).toBe('offline');
    expect(pickMachine([], ['gone'])).toBeNull();
  });
});

describe('withMachineAgents', () => {
  it("replaces one machine's agents, and adds or drops a label", () => {
    const list = [machine('a', { claude: true }, { goose: 'goose' }), machine('b', { claude: true })];
    const added = withMachineAgents(list, 'a', { claude: true, cline: true }, { cline: 'Cline' });
    expect(added[0].metadata).toEqual({
      available_agents: { claude: true, cline: true },
      agent_labels: { goose: 'goose', cline: 'Cline' },
    });
    expect(added[1]).toBe(list[1]);

    const removed = withMachineAgents(added, 'a', undefined, { cline: null });
    expect(removed[0].metadata).toEqual({
      available_agents: { claude: true, cline: true },
      agent_labels: { goose: 'goose' },
    });
  });
});

describe('installTarget', () => {
  it("points at the agent's guide, or at the launcher that downloads the agent", () => {
    expect(installTarget({ id: 'claude' }).url).toContain('claude.com');
    expect(installTarget({ id: 'goose', entry: goose })).toEqual({ url: goose.install_url });
    expect(installTarget({ id: 'cline', entry: cline }).launcher).toBe('Node.js');
    expect(installTarget({ id: 'x', entry: { ...cline, command: ['uvx', 'x'] } }).launcher).toBe('uv');
    expect(installTarget({ id: 'by-hand' }).url).toBeUndefined();
  });
});

describe('providersSettingsHref', () => {
  it('keeps the machine when there is one', () => {
    expect(providersSettingsHref('m-1')).toBe('/dashboard/settings?tab=providers&machine=m-1');
    expect(providersSettingsHref(null)).toBe('/dashboard/settings?tab=providers');
  });
});
