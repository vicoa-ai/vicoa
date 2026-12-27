import { getSessionTitle } from '@/components/dashboard/session-display';
import { basename } from '@/components/files-git-panel/panel-parts';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { useMessageStoreEntry } from '@/lib/hooks/use-message-store-entry';
import { useNow } from '@/lib/hooks/use-session-liveness';
import { isReachable, resolveLiveState } from '@/lib/session-liveness';
import { isWithinResumeGrace } from '@/lib/session-resume';
import { awaitsUser } from '@/lib/started-sessions';
import { useAgentProfiles } from '@/lib/use-agent-profiles';

export function useSessionLabel(instanceId: string) {
  const entry = useMessageStoreEntry(instanceId);
  const { recentInstances } = useAgentDashboard();
  const listed = recentInstances.find((r) => r.id === instanceId) ?? null;
  const row = entry?.instance ?? listed;
  const agentTypeName = row?.agent_type_name ?? null;
  // The sidebar row's title, so a chat reads the same in both places.
  const folder = row?.project ? basename(row.project.replace(/\/+$/, '')) : '';
  const title = listed
    ? getSessionTitle({ ...listed, name: row?.name || listed.name })
    : row?.name || folder || agentTypeName || 'Code agent';
  // The list row takes live updates for every session, the loaded chat only while on screen.
  const statusRow = listed ?? entry?.instance ?? null;
  const now = useNow();
  const live = isWithinResumeGrace(instanceId, now) ? 'live' : resolveLiveState(statusRow, undefined, now);
  const ownedBySomeoneElse = !!listed?.owner || entry?.instance?.is_owner === false;
  const { byId: profiles } = useAgentProfiles();
  const profileId = row?.agent_profile_id ?? null;
  return {
    title,
    agentTypeName,
    profile: profileId ? (profiles.get(profileId) ?? null) : null,
    pinned: !!row?.pinned_at,
    working: statusRow?.status === 'ACTIVE' && isReachable(live),
    unread: !!statusRow && awaitsUser(statusRow) && !ownedBySomeoneElse,
  };
}
