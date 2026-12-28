import { getBackendAPI, refusalReason, type AgentProfile } from '@/lib/backend-api';
import { toast } from '@/lib/toast';
import { dropAgentProfile, refreshAgentProfiles } from '@/lib/use-agent-profiles';

const PAUSED_EVENT = 'vicoa:automations-paused';

/** Hears when deleting an agent paused automations. */
export function onAutomationsPaused(listener: () => void): () => void {
  window.addEventListener(PAUSED_EVENT, listener);
  return () => window.removeEventListener(PAUSED_EVENT, listener);
}

/** What the question before a delete says, given how many automations it pauses. */
export function whatDeletingAgentDoes(automations: number): string {
  if (automations === 0) return 'This also deletes its instructions and memory.';
  const paused = automations === 1 ? 'its automation' : `its ${automations} automations`;
  return `This also deletes its instructions and memory, and pauses ${paused}.`;
}

export async function deleteAgent(profile: AgentProfile): Promise<void> {
  dropAgentProfile(profile.id);
  try {
    const { automations_affected } = await getBackendAPI(true).deleteAgentProfile(profile.id);
    if (automations_affected > 0) window.dispatchEvent(new Event(PAUSED_EVENT));
  } catch (err) {
    console.error('Failed to delete agent:', err);
    refreshAgentProfiles();
    toast.error(`Couldn't delete “${profile.name}”`, { description: refusalReason(err) });
  }
}
