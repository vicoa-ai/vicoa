import { getBackendAPI, refusalReason, type AgentProfile } from '@/lib/backend-api';
import { toast } from '@/lib/toast';
import { showAgentProfile } from '@/lib/use-agent-profiles';

/** Pausing holds an agent's schedule and its task runs back. You can still talk
 *  to it. */
export async function setAgentPaused(profile: AgentProfile, paused: boolean): Promise<void> {
  showAgentProfile({ ...profile, paused_at: paused ? new Date().toISOString() : null });
  try {
    showAgentProfile(await getBackendAPI(true).setAgentProfilePaused(profile.id, paused));
  } catch (err) {
    console.error('Failed to pause or resume an agent:', err);
    showAgentProfile(profile);
    toast.error(`Couldn't ${paused ? 'pause' : 'resume'} ${profile.name}`, {
      description: refusalReason(err),
    });
  }
}
