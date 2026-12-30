'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { newSessionParams, type NewSessionTarget } from '@/components/dashboard/new-session-button';
import { AgentIntro } from '@/components/dashboard/agent-intro';
import type { NewSessionEmbed, StartedIn } from '@/app/dashboard/sessions/new/new-session-view';
import { isAgentWorkspace } from '@/lib/agent-chat-paths';
import type { AgentProfile, MachineSummary } from '@/lib/backend-api';
import { chatPlaceDraftKey, newChatDraftKey } from '@/lib/new-session-draft';
import { canonicalPath } from '@/lib/project-paths';
import { useMachines } from '@/lib/use-machines';
import { activeTab, findGroup, startChat } from '@/lib/workspace/layout';
import type { TabBodyProps } from './tab-kinds';
import { useWorkspaceAgent } from './use-workspace-agent';
import { useWorkspaceSession } from './use-workspace-session';
import { useWorkspace } from './workspace-context';

function Loading() {
  return (
    <div className="flex h-full items-center justify-center">
      <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
    </div>
  );
}

// The composer is the new-session page's: loaded when a new chat first opens,
// not with every session.
const NewSessionView = dynamic(
  () => import('@/app/dashboard/sessions/new/new-session-view').then((m) => m.NewSessionView),
  { ssr: false, loading: Loading },
);

/**
 * Where a new chat in this workspace starts: its folder on its machine. A
 * worktree goes through its repo with the worktree picked, as the sidebar's
 * "+" does. Null for a workspace without a folder.
 */
export function useNewChatTarget(): NewSessionTarget | null {
  const { identity } = useWorkspace();
  const session = useWorkspaceSession();
  const repoRoot = session?.instance_metadata?.repo_root ?? null;
  const worktreeName = session?.worktree_name ?? null;
  return useMemo<NewSessionTarget | null>(() => {
    if (!identity.cwd) return null;
    if (worktreeName && repoRoot) {
      return {
        directory: repoRoot,
        machineId: identity.machineId,
        worktreePath: identity.cwd,
        worktreeBranch: worktreeName,
      };
    }
    return { directory: identity.cwd, machineId: identity.machineId };
  }, [identity.cwd, identity.machineId, worktreeName, repoRoot]);
}

/**
 * A new chat being written: the new-session composer, set to this
 * workspace's folder. Once its session starts the tab becomes that session's
 * chat, in place. A session started somewhere else (another folder, a new
 * worktree) belongs to another workspace: the tab closes and that workspace
 * opens on it. In the side panel, which shows sessions of any folder, only a
 * new worktree's does: its setup commands run in its own workspace.
 */
export function NewChatTabBody({ tab }: TabBodyProps) {
  const { identity } = useWorkspace();
  const forTask = tab.ref.kind === 'new-chat' && !!tab.ref.taskId;
  if (isAgentWorkspace(identity) && !forTask) return <AgentChatTab tab={tab} />;
  return <ProjectChatTab tab={tab} />;
}

/** One more session with the agent whose folder this is, in place of the
 *  new-session composer: what it runs as and where is settled. */
function AgentChatTab({ tab }: Pick<TabBodyProps, 'tab'>) {
  const ws = useWorkspace();
  const { agent, loaded } = useWorkspaceAgent();
  const machine = useWorkspaceMachine();
  if (!agent) return loaded ? <ProjectChatTab tab={tab} /> : <Loading />;
  const group = findGroup(ws.layout.root, ws.layout.focusedGroupId);
  return (
    <AgentIntro
      profile={agent}
      {...machine}
      beside={agent.home ?? ws.identity.cwd}
      draftKey={newChatDraftKey(tab.ref.kind === 'new-chat' ? tab.ref.draftId : '')}
      inUse={(group ? activeTab(group)?.id : null) === tab.id}
      onStarted={(sessionId) => ws.update((layout) => startChat(layout, tab.id, sessionId))}
    />
  );
}

function useWorkspaceMachine(): { machine: MachineSummary | null; machinesLoaded: boolean } {
  const { machineId } = useWorkspace().identity;
  const { machines } = useMachines();
  return {
    machine: machines?.find((machine) => machine.machine_id === machineId) ?? null,
    machinesLoaded: machines !== undefined,
  };
}

function ProjectChatTab({ tab }: Pick<TabBodyProps, 'tab'>) {
  const ws = useWorkspace();
  const wsRef = useRef(ws);
  wsRef.current = ws;
  const router = useRouter();
  const target = useNewChatTarget();
  const draftId = tab.ref.kind === 'new-chat' ? tab.ref.draftId : '';
  const taskId = tab.ref.kind === 'new-chat' ? (tab.ref.taskId ?? null) : null;
  const subtasks = tab.ref.kind === 'new-chat' ? (tab.ref.subtaskIds ?? []).join(',') : '';
  const agent = tab.ref.kind === 'new-chat' ? (tab.ref.agent ?? null) : null;
  const inSidePanel = tab.ref.kind === 'new-chat' && tab.ref.side === true;
  const query = useMemo(() => {
    if (!target) return null;
    const params = newSessionParams(target);
    // Started from a task: the composer opens with it (and its chosen
    // sub-tasks) picked.
    if (taskId) params.set('taskId', taskId);
    if (taskId && subtasks) params.set('subtasks', subtasks);
    if (agent) params.set('agent', agent);
    return params.toString();
  }, [target, taskId, subtasks, agent]);
  const params = useMemo(() => new URLSearchParams(query ?? ''), [query]);
  const group = findGroup(ws.layout.root, ws.layout.focusedGroupId);
  const focused = (group ? activeTab(group)?.id : null) === tab.id;

  const onStarted = useCallback(
    (instanceId: string, startedIn: StartedIn | null) => {
      const { identity, update, closeTab } = wsRef.current;
      const here =
        startedIn !== null &&
        identity.hasFolder &&
        startedIn.machineId === identity.machineId &&
        canonicalPath(startedIn.cwd, startedIn.homeDir ?? identity.homeDir) === identity.cwd;
      if (here || (inSidePanel && startedIn !== null)) {
        update((layout) => startChat(layout, tab.id, instanceId));
        return;
      }
      closeTab(tab.id);
      router.push(`/dashboard/sessions/${encodeURIComponent(instanceId)}`);
    },
    [router, tab.id, inSidePanel],
  );

  const embed = useMemo<NewSessionEmbed>(
    () => ({ params, draftKey: newChatDraftKey(draftId), focused, onStarted }),
    [params, draftId, focused, onStarted],
  );
  // The folder is read once, when the composer mounts: wait for it.
  if (!draftId || query === null) return <Loading />;
  return <NewSessionView embed={embed} />;
}

/** The composer for a workspace with no session left to offer: set to its
 *  folder, or to the last setup used when it has none. */
export function ChatPlaceComposer({ focused }: { focused: boolean }) {
  const { identity } = useWorkspace();
  const { agent, loaded } = useWorkspaceAgent();
  if (isAgentWorkspace(identity)) {
    if (!loaded) return <Loading />;
    if (agent) return <AgentChatPlace agent={agent} focused={focused} />;
  }
  return <ProjectChatPlace focused={focused} />;
}

function AgentChatPlace({ agent, focused }: { agent: AgentProfile; focused: boolean }) {
  const { identity } = useWorkspace();
  const router = useRouter();
  const machine = useWorkspaceMachine();
  return (
    <AgentIntro
      profile={agent}
      {...machine}
      beside={agent.chat_session_id ? (agent.home ?? identity.cwd) : null}
      draftKey={chatPlaceDraftKey(identity.key)}
      inUse={focused}
      onStarted={(sessionId) => router.push(`/dashboard/sessions/${encodeURIComponent(sessionId)}`)}
    />
  );
}

function ProjectChatPlace({ focused }: { focused: boolean }) {
  const { identity } = useWorkspace();
  const router = useRouter();
  const target = useNewChatTarget();
  // Read once: the target can come from the closed session's row, which then
  // leaves the list.
  const [params] = useState(() => (target ? newSessionParams(target) : new URLSearchParams()));
  const onStarted = useCallback(
    (instanceId: string) => router.push(`/dashboard/sessions/${encodeURIComponent(instanceId)}`),
    [router],
  );
  const embed = useMemo<NewSessionEmbed>(
    () => ({ params, draftKey: chatPlaceDraftKey(identity.key), focused, onStarted, unasked: true }),
    [params, identity.key, focused, onStarted],
  );
  return <NewSessionView embed={embed} />;
}
