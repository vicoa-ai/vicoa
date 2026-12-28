'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Bot, Loader2, Pencil } from 'lucide-react';

import { AgentIntro } from '@/components/dashboard/agent-intro';
import { AgentSummaryCard } from '@/components/dashboard/agent-summary';
import { LoadError } from '@/components/dashboard/load-error';
import { PageHeaderLead } from '@/components/dashboard/page-header-lead';
import { SessionActionsMenu } from '@/components/dashboard/session-actions-menu';
import {
  SessionSummaryColumn,
  SessionSummaryToggle,
  useSessionSummary,
} from '@/components/dashboard/session-summary';
import { DesktopWindowControlsSpacer } from '@/components/desktop/window-chrome';
import { Button } from '@/components/ui/button';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import { SidePanelButton } from '@/components/workspace/layout-view';
import { loadWorkspace } from '@/components/workspace/load-workspace';
import { PagePanel, useAgentPagePanel } from '@/components/workspace/page-panel';
import { machineForAgent } from '@/lib/agent-chat';
import { AGENT_PANEL, NEW_CHAT_PARAM, PANEL_PARAM, agentChatPath, agentSettingsPath } from '@/lib/agent-chat-paths';
import { DRAG_REGION, NO_DRAG } from '@/lib/app-region';
import type { AgentProfile } from '@/lib/backend-api';
import { useLaneGlide } from '@/components/chat-view/use-lane-glide';
import { useIsFirstSending } from '@/lib/first-send';
import { recordLoadFailure } from '@/lib/load-failure';
import { SUMMARY_CHAT_LANE } from '@/lib/session-summary';
import { agentPrincipal, loadAgentProfiles, useAgentProfiles } from '@/lib/use-agent-profiles';
import { useLocalMachineId } from '@/lib/use-is-local-machine';
import { useMachines } from '@/lib/use-machines';
import { openBeside, type AgentTabView } from '@/lib/workspace/layout';
import { arriveInPlaceOf, arriveWithPanel } from '@/lib/workspace/session-signals';

/** An agent's chat, or a new one in its place, until the first message; from then
 *  on the chat is a session. */
export default function AgentChatPage() {
  const { agentId } = useParams<{ agentId: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const asksForAgent = searchParams.get(PANEL_PARAM) === AGENT_PANEL;
  const asksForNew = searchParams.has(NEW_CHAT_PARAM);
  const { byId, loaded, error } = useAgentProfiles();
  const profile = byId.get(agentId);

  // A chat that begins on this page stays on it until its session opens.
  const [begins, setBegins] = useState<{ agentId: string; replaces: string | null } | null>(null);
  const beginsHere = !!profile && begins?.agentId === profile.id;
  if (profile && !beginsHere && (asksForNew || !profile.chat_session_id)) {
    setBegins({ agentId: profile.id, replaces: profile.chat_session_id ?? null });
  }

  const chatPath = profile?.chat_session_id && !beginsHere && !asksForNew
    ? asksForAgent
      ? agentSettingsPath(profile)
      : agentChatPath(profile)
    : null;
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
  if (!profile || !beginsHere || chatPath) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="size-4 animate-spin text-muted-foreground" />
      </div>
    );
  }
  return (
    <NewAgentChat key={profile.id} profile={profile} replaces={begins.replaces} asksForAgent={asksForAgent} />
  );
}

function NewAgentChat({
  profile,
  replaces,
  asksForAgent,
}: {
  profile: AgentProfile;
  /** The chat a new one takes the place of, if there is one. */
  replaces: string | null;
  asksForAgent: boolean;
}) {
  const router = useRouter();
  const { machines } = useMachines();
  const { id: localMachineId } = useLocalMachineId();
  // A computer picked for this chat, until the agent's own is changed.
  const [picked, setPicked] = useState<{ machineId: string; insteadOf: string | null } | null>(null);
  const machine = machineForAgent(
    {
      default_machine_id:
        picked?.insteadOf === profile.default_machine_id ? picked.machineId : profile.default_machine_id,
    },
    machines ?? [],
    localMachineId,
  );

  const panel = useAgentPagePanel(profile.id);
  const { ready, update } = panel;
  const showAgent = useCallback(
    (view?: AgentTabView) =>
      update((l) =>
        openBeside(l, { kind: 'agent', agentProfileId: profile.id, ...(view ? { view } : {}) }, l.focusedGroupId),
      ),
    [profile.id, update],
  );
  useEffect(() => {
    if (!asksForAgent || !ready) return;
    showAgent();
    router.replace(agentChatPath(profile), { scroll: false });
  }, [asksForAgent, ready, showAgent, profile, router]);
  const startTaskSession = useCallback(
    (taskId: string, subtaskIds: string[]) => {
      const params = new URLSearchParams({ taskId });
      if (subtaskIds.length > 0) params.set('subtasks', subtaskIds.join(','));
      router.push(`/dashboard/sessions/new?${params.toString()}`);
    },
    [router],
  );
  const shownPanel = useRef(panel);
  shownPanel.current = panel;
  const opened = useRef(false);
  const openStarted = useCallback(
    (sessionId: string) => {
      if (opened.current) return;
      opened.current = true;
      if (replaces) arriveInPlaceOf(sessionId, replaces);
      if (shownPanel.current.shown) arriveWithPanel(sessionId, shownPanel.current.layout);
      router.replace(`/dashboard/sessions/${sessionId}`);
    },
    [replaces, router],
  );
  const draftKey = `agent-chat:${profile.id}`;
  // The chat can also begin on another device. One that begins here opens once
  // it is loaded, not as soon as the agent has it.
  const isSending = useIsFirstSending(draftKey);
  const chatId = profile.chat_session_id;
  useEffect(() => {
    if (chatId && chatId !== replaces && !isSending) openStarted(chatId);
  }, [chatId, replaces, isSending, openStarted]);
  useEffect(() => {
    void loadWorkspace();
  }, []);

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
      onPickMachine={(machineId) => setPicked({ machineId, insteadOf: profile.default_machine_id })}
      onShowMemory={() => showAgent('memory')}
      onOpenedBeside={() => summary.setFloating(false)}
    />
  );

  return (
    <div className="flex h-full">
      <div
        ref={setColumn}
        onPointerDownCapture={panel.focusComposer}
        onFocusCapture={panel.focusComposer}
        className="flex h-full min-w-0 flex-1 flex-col"
      >
        <header style={DRAG_REGION} className="flex h-12 shrink-0 items-center gap-2 pl-2 pr-2 sm:pl-6">
          <PageHeaderLead />
          <PrincipalAvatar principal={agentPrincipal(profile)} size="xs" className="size-[18px]" />
          <h1 className="min-w-0 truncate font-mono text-sm">{profile.name}</h1>
          <div
            style={NO_DRAG}
            className="ml-auto flex shrink-0 items-center gap-0.5 [:has(>[data-panel=closing])_&]:invisible"
          >
            <SessionActionsMenu
              extraActions={[{ label: 'Edit agent', icon: Pencil, onClick: () => showAgent() }]}
              className="h-8 w-8 p-0 hover:bg-muted"
              iconClassName="size-3.5"
              contentClassName="font-mono"
            />
            <SessionSummaryToggle state={summary}>{card}</SessionSummaryToggle>
            {!panel.shown && (
              <>
                <SidePanelButton shown={false} onToggle={panel.toggle} />
                <DesktopWindowControlsSpacer />
              </>
            )}
          </div>
        </header>
        <div className="relative min-h-0 flex-1">
          <AgentIntro
            profile={profile}
            machine={machine}
            machinesLoaded={machines !== undefined}
            beside={null}
            replaces={replaces}
            draftKey={draftKey}
            lane={lane}
            inUse={!panel.sessionInUse}
            onStarted={openStarted}
          />
          <SessionSummaryColumn state={summary}>{card}</SessionSummaryColumn>
        </div>
      </div>
      {panel.ready && (
        <PagePanel panel={panel} projectId={null} machineOnline={false} startTaskSession={startTaskSession} />
      )}
    </div>
  );
}
