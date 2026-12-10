'use client';

import type { AgentInstanceDetail, AgentInstanceResponse } from '@/lib/backend-api';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { useMessageStoreEntry } from '@/lib/hooks/use-message-store-entry';
import { useWorkspace } from './workspace-context';

/** The session the URL names in this workspace: its loaded detail, else its
 *  sidebar row. Where the workspace's project, task and worktree come from. */
export function useWorkspaceSession(): AgentInstanceDetail | AgentInstanceResponse | null {
  const { instanceId } = useWorkspace();
  const entry = useMessageStoreEntry(instanceId);
  const { recentInstances } = useAgentDashboard();
  return entry?.instance ?? recentInstances.find((r) => r.id === instanceId) ?? null;
}
