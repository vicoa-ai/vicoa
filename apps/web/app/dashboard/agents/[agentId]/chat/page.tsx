'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Bot, Loader2, Pencil } from 'lucide-react';

import { AgentIntro } from '@/components/dashboard/agent-intro';
import { AgentMemoryDialog } from '@/components/dashboard/agent-memory-pane';
import { AgentSummaryCard } from '@/components/dashboard/agent-summary';
import { LoadError } from '@/components/dashboard/load-error';
import { PageHeaderLead } from '@/components/dashboard/page-header-lead';
import { SessionActionsMenu } from '@/components/dashboard/session-actions-menu';
import {
  SessionSummaryColumn,
  SessionSummaryToggle,
  useSessionSummary,
} from '@/components/dashboard/session-summary';
import { Button } from '@/components/ui/button';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import { machineForAgent } from '@/lib/agent-chat';
import { agentChatPath } from '@/lib/agent-chat-paths';
import { agentPauseAction } from '@/lib/agent-pause';
import { DRAG_REGION, NO_DRAG } from '@/lib/app-region';
import type { AgentProfile } from '@/lib/backend-api';
import { useLaneGlide } from '@/components/chat-view/use-lane-glide';
import { recordLoadFailure } from '@/lib/load-failure';
import { SUMMARY_CHAT_LANE } from '@/lib/session-summary';
import { agentPrincipal, loadAgentProfiles, useAgentProfiles } from '@/lib/use-agent-profiles';
import { useLocalMachineId } from '@/lib/use-is-local-machine';
import { useMachines } from '@/lib/use-machines';

/** An agent's chat until its first message; from then on the chat is a session. */
export default function AgentChatPage() {
  const { agentId } = useParams<{ agentId: string }>();
  const router = useRouter();
  const { byId, loaded, error } = useAgentProfiles();
  const profile = byId.get(agentId);

  const chatPath = profile?.chat_session_id ? agentChatPath(profile) : null;
  useEffect(() => {
    if (chatPath) router.replace(chatPath);
  }, [chatPath, router]);

  if (!loaded && error) {
    return (
      <LoadError
        title="Couldn't load this agent"
        failure={recordLoadFailure(null, { error, startedAt: 0, failedAt: 0 })}
        onRetry={loadAgentProfiles}
      />
    );
  }
  if (loaded && !profile) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 font-mono text-sm text-muted-foreground">
        This agent is no longer here.
        <Button variant="outline" size="sm" className="cursor-pointer" onClick={() => router.push('/dashboard/agents')}>
          <Bot className="size-3.5" />
          All agents
        </Button>
      </div>
    );
  }
  if (!profile || chatPath) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="size-4 animate-spin text-muted-foreground" />
      </div>
    );
  }
  return <NewAgentChat key={profile.id} profile={profile} />;
}

function NewAgentChat({ profile }: { profile: AgentProfile }) {
  const router = useRouter();
  const { machines } = useMachines();
  const { id: localMachineId } = useLocalMachineId();
  const [pickedMachineId, setPickedMachineId] = useState<string | null>(null);
  const machine = machineForAgent(
    { default_machine_id: pickedMachineId ?? profile.default_machine_id },
    machines ?? [],
    localMachineId,
  );
  const [showsMemory, setShowsMemory] = useState(false);

  const [column, setColumn] = useState<HTMLDivElement | null>(null);
  const summary = useSessionSummary(column, true);
  const lane = summary.docked ? SUMMARY_CHAT_LANE : null;
  const cardComesIn = summary.change === 'click' ? summary.docked : !summary.docked;
  useLaneGlide(column, lane, summary.change === null ? null : cardComesIn ? 'panel-in' : 'panel-out');
  const card = (
    <AgentSummaryCard
      profile={profile}
      machineId={machine?.machine_id ?? null}
      machines={machines}
      onPickMachine={setPickedMachineId}
      onShowMemory={() => setShowsMemory(true)}
      onOpenedBeside={() => summary.setFloating(false)}
    />
  );

  return (
    <div ref={setColumn} className="flex h-full min-w-0 flex-col">
      <header style={DRAG_REGION} className="flex h-11 shrink-0 items-center gap-2 px-4">
        <PageHeaderLead className="-ml-2" />
        <PrincipalAvatar principal={agentPrincipal(profile)} size="xs" />
        <h1 className="min-w-0 truncate font-mono text-sm">{profile.name}</h1>
        <div style={NO_DRAG} className="ml-auto flex shrink-0 items-center gap-0.5">
          <SessionActionsMenu
            extraActions={[
              {
                label: 'Edit agent',
                icon: Pencil,
                onClick: () => router.push(`/dashboard/agents?agent=${profile.id}`),
              },
              agentPauseAction(profile),
            ]}
            className="h-8 w-8 p-0 hover:bg-muted"
            iconClassName="size-3.5"
            contentClassName="font-mono"
          />
          <SessionSummaryToggle state={summary}>{card}</SessionSummaryToggle>
        </div>
      </header>
      <div className="relative min-h-0 flex-1">
        <AgentIntro
          profile={profile}
          machine={machine}
          machinesLoaded={machines !== undefined}
          beside={null}
          draftKey={`agent-chat:${profile.id}`}
          lane={lane}
          inUse
          onStarted={(sessionId) => router.replace(`/dashboard/sessions/${sessionId}`)}
        />
        <SessionSummaryColumn state={summary}>{card}</SessionSummaryColumn>
      </div>
      <AgentMemoryDialog profile={profile} open={showsMemory} onOpenChange={setShowsMemory} />
    </div>
  );
}
