import { agentOfFolder } from '@/lib/agent-chat-paths';
import type { AgentProfile } from '@/lib/backend-api';
import { useAgentProfiles } from '@/lib/use-agent-profiles';
import { useWorkspace } from './workspace-context';

/** The agent whose own folder this workspace is. Null for a project's, and until
 *  the agents are `loaded`. */
export function useWorkspaceAgent(): { agent: AgentProfile | null; loaded: boolean } {
  const { identity } = useWorkspace();
  const { profiles, loaded } = useAgentProfiles();
  return { agent: agentOfFolder(profiles, identity.cwd, identity.homeDir), loaded };
}
