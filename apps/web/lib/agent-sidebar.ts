import { CLOSED_STATUSES } from '@/components/dashboard/session-grouping';
import { agentHomeOf } from '@/lib/agent-chat-paths';
import type { AgentInstanceResponse, AgentProfile, ProjectResponse } from '@/lib/backend-api';
import { pathBasename } from '@/lib/project-paths';
import { sessionsStartedBelow } from '@/lib/started-sessions';

export interface AgentRow {
  profile: AgentProfile;
  /** Null until it is loaded, and for an agent never talked to. */
  chat: AgentInstanceResponse | null;
  /** What is open under it, oldest first: more sessions in its own folder, and
   *  every session started from there. */
  sessions: AgentInstanceResponse[];
}

export interface AgentSidebar {
  agents: AgentRow[];
  /** The sessions of the workspaces, those drawn under an agent included. */
  workspaces: AgentInstanceResponse[];
  drawnUnderAgent: ReadonlySet<string>;
}

/**
 * The sidebar's sessions, split over the agents and the workspaces. An agent's
 * own folder is no workspace, so what runs there shows under the agent alone. A
 * session it started elsewhere still counts for the workspace it runs in. A
 * pinned session, with all it started, stays among the pinned ones.
 *
 * `profiles` is null while the agents are loading: their folders' sessions are
 * in neither place then.
 */
export function splitAgentSessions(
  sessions: readonly AgentInstanceResponse[],
  profiles: readonly AgentProfile[] | null,
): AgentSidebar {
  const agentIds = new Set(profiles?.map((profile) => profile.id));
  const agentByChat = new Map(profiles?.map((profile) => [profile.chat_session_id, profile.id]));
  const atHome = new Map<string, AgentInstanceResponse[]>();
  const workspaces: AgentInstanceResponse[] = [];
  for (const session of sessions) {
    const isAgents =
      !session.owner &&
      !session.pinned_at &&
      (agentByChat.has(session.id) || agentHomeOf(session.project, session.home_dir) !== null);
    const agentId = agentByChat.get(session.id) ?? session.agent_profile_id;
    if (!isAgents || (profiles && !(agentId && agentIds.has(agentId)))) {
      workspaces.push(session);
    } else if (agentId) {
      atHome.set(agentId, [...(atHome.get(agentId) ?? []), session]);
    }
  }

  const unpinned = sessions.filter((session) => !session.pinned_at && !session.owner);
  const drawnUnderAgent = new Set<string>();
  const agents = (profiles ?? []).map((profile): AgentRow => {
    const home = atHome.get(profile.id) ?? [];
    const starters = new Set([profile.chat_session_id, ...home.map((session) => session.id)]);
    const under = new Map(
      [...starters]
        .flatMap((id) => (id ? sessionsStartedBelow(id, unpinned) : []))
        .concat(home)
        .filter((session) => session.id !== profile.chat_session_id && !CLOSED_STATUSES.has(session.status))
        .map((session) => [session.id, session] as const),
    );
    for (const id of under.keys()) drawnUnderAgent.add(id);
    return {
      profile,
      chat: home.find((session) => session.id === profile.chat_session_id) ?? null,
      sessions: [...under.values()].sort((a, b) => a.started_at.localeCompare(b.started_at)),
    };
  });
  return { agents, workspaces, drawnUnderAgent };
}

/** Where a session listed under its agent runs; null in the agent's own folder. */
export function placeUnderAgent(
  session: Pick<AgentInstanceResponse, 'project' | 'project_id' | 'home_dir'>,
  projects: ReadonlyMap<string, Pick<ProjectResponse, 'name'>>,
): string | null {
  if (agentHomeOf(session.project, session.home_dir)) return null;
  const project = session.project_id ? projects.get(session.project_id) : undefined;
  return project?.name || (session.project ? pathBasename(session.project) : null);
}
