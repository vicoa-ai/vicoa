import { CirclePlay, Pause } from 'lucide-react';

import type { SessionExtraAction } from '@/components/dashboard/session-actions-menu';
import { getBackendAPI, refusalReason, type AgentProfile } from '@/lib/backend-api';
import { toast } from '@/lib/toast';
import { showAgentProfile } from '@/lib/use-agent-profiles';

/** Pausing holds an agent's schedule and its task runs back. You can still talk
 *  to it. */
export async function setAgentPaused(profile: AgentProfile, paused: boolean): Promise<void> {
  showAgentProfile({ ...profile, paused_at: paused ? new Date().toISOString() : null });
  try {
    showAgentProfile(await getBackendAPI(true).setAgentProfilePaused(profile.id, paused));
    if (!paused) toast.success(`${profile.name} is running again`);
  } catch (err) {
    console.error('Failed to pause or resume an agent:', err);
    showAgentProfile(profile);
    toast.error(`Couldn't ${paused ? 'pause' : 'resume'} ${profile.name}`, {
      description: refusalReason(err),
    });
  }
}

/** The menu entry that pauses an agent, or lets it go on. */
export function agentPauseAction(profile: AgentProfile): SessionExtraAction {
  return profile.paused_at
    ? { label: 'Resume', icon: CirclePlay, onClick: () => void setAgentPaused(profile, false) }
    : { label: 'Pause', icon: Pause, onClick: () => void setAgentPaused(profile, true) };
}
