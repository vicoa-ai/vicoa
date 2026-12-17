import { AGENT_CATALOG_FALLBACK } from '@/lib/agent-catalog';

function normalize(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * The agent id to ask a machine's `scan-commands` for: the session's configured
 * one, else one from its display name. A name that matches no agent gives an id
 * with no list, never Claude's; `''` when there is neither. Twin of the app's
 * `lib/custom_code/utils/command_agent.dart`.
 */
export function commandAgentId(configuredAgent: unknown, agentTypeName?: string | null): string {
  const configured = typeof configuredAgent === 'string' ? configuredAgent.trim().toLowerCase() : '';
  if (configured) return configured;

  const name = normalize(agentTypeName ?? '');
  const withoutCli = name.replace(/cli$/, '');
  const known = AGENT_CATALOG_FALLBACK.agents.find(({ id, label }) =>
    [id, normalize(label)].some((form) => form === name || form === withoutCli),
  );
  if (known) return known.id;

  const renamed = ['opencode', 'codex', 'claude'].find((id) => name.includes(id));
  return renamed ?? (withoutCli || name);
}
