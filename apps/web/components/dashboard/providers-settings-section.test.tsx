import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { AGENT_CATALOG_FALLBACK, type AgentCatalog } from '@/lib/agent-catalog';
import type { MachineSummary } from '@/lib/backend-api';
import { providerRows } from './providers-settings-section';

const catalog: AgentCatalog = {
  ...AGENT_CATALOG_FALLBACK,
  acp_catalog: [
    {
      id: 'cline',
      label: 'Cline',
      description: 'Coding agent',
      command: ['cline', '--acp'],
      install_url: 'https://cline.bot/cli',
    },
  ],
};

function machineWith(installed: boolean): MachineSummary {
  return {
    machine_id: 'alpha',
    recent_directories: [],
    metadata: {
      available_agents: { 'agoragentic-acp': installed },
      agent_labels: { 'agoragentic-acp': 'Agoragentic' },
    },
  };
}

describe('a provider whose catalog entry was taken out', () => {
  it('stays listed as connected while its launcher is found', () => {
    const rows = providerRows(catalog, [machineWith(true)]);
    const row = rows.connected.find((r) => r.id === 'agoragentic-acp');
    expect(row).toMatchObject({ label: 'Agoragentic', source: 'config', entry: undefined });
    expect(row?.machines.map((m) => m.machine_id)).toEqual(['alpha']);
  });

  it('stays listed as added while its launcher is missing', () => {
    const rows = providerRows(catalog, [machineWith(false)]);
    const row = rows.addedMissing.find((r) => r.id === 'agoragentic-acp');
    expect(row).toMatchObject({ label: 'Agoragentic', source: 'config', entry: undefined });
    expect(row?.addedOn.map((m) => m.machine_id)).toEqual(['alpha']);
  });

  it('keeps its mark rather than a letter square', () => {
    const html = renderToStaticMarkup(<AgentTypeIcon agentTypeName="agoragentic-acp" size={18} whiteForOpenAI />);
    expect(html).toContain('/images/acp/agoragentic-acp.svg');
  });
});
