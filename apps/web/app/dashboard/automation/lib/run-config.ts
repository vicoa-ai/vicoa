import type { RunPick } from '@/components/dashboard/agent-model-picker';
import {
  effortField,
  reconcileAgainst,
  type AgentCatalog,
  type ReconcileOptions,
  type SessionConfig,
} from '@/lib/agent-catalog';
import type { AgentProfile } from '@/lib/backend-api';

/** Kept as stored: only the machine's own lists can tell what a run can't take. */
export function storedConfig(stored: Record<string, unknown>): SessionConfig {
  const setting = (name: keyof SessionConfig) => {
    const value = stored[name];
    return typeof value === 'string' && value ? value : undefined;
  };
  return {
    agent: setting('agent') ?? 'claude',
    model: setting('model'),
    thinking_effort: setting('thinking_effort'),
    reasoning_effort: setting('reasoning_effort'),
    permission_mode: setting('permission_mode'),
    opencode_mode: setting('opencode_mode'),
  };
}

export function savedAgentConfig({ agent, config }: Pick<AgentProfile, 'agent' | 'config'>): SessionConfig {
  return { ...storedConfig(config), agent };
}

export function configAfterPick(
  previous: SessionConfig | undefined,
  { agentId, model, effort }: RunPick,
  catalog: AgentCatalog,
  options: ReconcileOptions,
): SessionConfig {
  const picked: SessionConfig = {
    ...previous,
    agent: agentId,
    ...(model ? { model } : {}),
    ...(effort !== undefined ? { [effortField(agentId)]: effort || undefined } : {}),
  };
  return reconcileAgainst(picked, catalog, options);
}
