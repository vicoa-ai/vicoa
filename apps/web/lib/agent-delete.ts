import { getBackendAPI, refusalReason, type AgentProfile } from '@/lib/backend-api';
import { toast } from '@/lib/toast';
import { dropAgentProfile, refreshAgentProfiles } from '@/lib/use-agent-profiles';

export async function deleteAgent(profile: AgentProfile): Promise<void> {
  dropAgentProfile(profile.id);
  try {
    await getBackendAPI(true).deleteAgentProfile(profile.id);
  } catch (err) {
    console.error('Failed to delete agent:', err);
    refreshAgentProfiles();
    toast.error(`Couldn't delete “${profile.name}”`, { description: refusalReason(err) });
  }
}
