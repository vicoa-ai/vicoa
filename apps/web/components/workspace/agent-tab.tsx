'use client';

import { useRouter } from 'next/navigation';

import { AgentDocumentPane } from '@/components/dashboard/agent-document-pane';
import { AgentOverview } from '@/components/dashboard/agent-overview';
import { ContentSwap } from '@/components/ui/swap';
import { deleteAgent } from '@/lib/agent-delete';
import type { AgentProfile } from '@/lib/backend-api';
import { useAgentProfiles } from '@/lib/use-agent-profiles';
import { askHistoryFor } from '@/lib/workspace/history-view';
import { updateTabRef, type AgentTabView } from '@/lib/workspace/layout';
import { WorkspaceLinksProvider } from '@/lib/workspace/links-context';
import { askTasksOf } from '@/lib/workspace/tasks-view';
import { useBesideLinks, useOpenFromTool } from './tab-bodies';
import type { TabBodyProps } from './tab-kinds';
import { useWorkspace } from './workspace-context';

/** One of the user's agents, beside its chat. */
export function AgentTabBody({ tab }: TabBodyProps) {
  const { byId, loaded } = useAgentProfiles();
  if (tab.ref.kind !== 'agent') return null;
  const profile = byId.get(tab.ref.agentProfileId);
  if (!profile) {
    return loaded ? (
      <div className="flex h-full items-center justify-center px-4 text-center font-mono text-sm text-muted-foreground">
        This agent is no longer here.
      </div>
    ) : null;
  }
  return <AgentTab key={profile.id} tabId={tab.id} profile={profile} view={tab.ref.view} />;
}

function AgentTab({ tabId, profile, view }: { tabId: string; profile: AgentProfile; view?: AgentTabView }) {
  const router = useRouter();
  const { update } = useWorkspace();
  const links = useBesideLinks();
  const openFromTool = useOpenFromTool();
  const show = (next?: AgentTabView) =>
    update((layout) =>
      updateTabRef(layout, tabId, { kind: 'agent', agentProfileId: profile.id, ...(next ? { view: next } : {}) }),
    );
  return (
    <WorkspaceLinksProvider value={links}>
      <ContentSwap value={view ?? 'overview'} className="h-full">
        {view ? (
          <AgentDocumentPane
            profile={profile}
            name={view}
            onBack={() => show()}
            onAsked={(sessionId) => openFromTool({ kind: 'session', instanceId: sessionId })}
          />
        ) : (
          <AgentOverview
            profile={profile}
            onShowDocument={show}
            onShowTasks={() => {
              askTasksOf(profile.id);
              openFromTool({ kind: 'tasks' });
            }}
            onShowSessions={() => {
              askHistoryFor({ agent: { profileId: profile.id } });
              openFromTool({ kind: 'history' });
            }}
            onDelete={() => {
              router.push('/dashboard/agents');
              void deleteAgent(profile);
            }}
          />
        )}
      </ContentSwap>
    </WorkspaceLinksProvider>
  );
}
