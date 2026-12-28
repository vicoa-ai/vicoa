import type { AgentProfile } from '@/lib/backend-api';
import { tildePath } from '@/lib/project-paths';

/** Where the server keeps a folder for each agent, on every computer it runs on
 *  (`protocol/agent_chat.py`). */
const AGENT_HOMES = '~/vicoa/agents/';
const AGENT_HOME_IN = /(?:^|\/)vicoa\/agents\/([^/]+)/;

/** The agent folder `path` is, or is inside of; null for any other folder. */
export function agentHomeOf(
  path: string | null | undefined,
  homeDir: string | null | undefined,
): string | null {
  if (!path) return null;
  const folder = path.replaceAll('\\', '/');
  // Without a home folder to compare with, an absolute path can only be told
  // by its shape.
  const name =
    homeDir || folder.startsWith('~')
      ? nameBelowHomes(tildePath(folder, homeDir?.replaceAll('\\', '/')))
      : AGENT_HOME_IN.exec(folder)?.[1];
  return name ? `${AGENT_HOMES}${name}` : null;
}

function nameBelowHomes(folder: string): string | null {
  return folder.startsWith(AGENT_HOMES) ? folder.slice(AGENT_HOMES.length).split('/', 1)[0] : null;
}

/** Whether a workspace is an agent's own folder, and not one of a project. */
export function isAgentWorkspace(
  workspace: { cwd: string | null; homeDir: string | null } | null,
): boolean {
  return agentHomeOf(workspace?.cwd, workspace?.homeDir) !== null;
}

export function agentOfFolder(
  profiles: readonly AgentProfile[],
  path: string | null | undefined,
  homeDir: string | null | undefined,
): AgentProfile | null {
  const home = agentHomeOf(path, homeDir);
  return (home !== null && profiles.find((profile) => profile.home === home)) || null;
}

/** On the page of an agent's chat: a new one, in place of the one it has. */
export const NEW_CHAT_PARAM = 'new';

export function agentNewChatPath({ id }: Pick<AgentProfile, 'id'>): string {
  return `/dashboard/agents/${id}/chat?${NEW_CHAT_PARAM}=1`;
}

export const PANEL_PARAM = 'panel';
export const AGENT_PANEL = 'agent';

/** The chat with the agent itself open beside it, to look at or change. */
export function agentSettingsPath(profile: Pick<AgentProfile, 'id' | 'chat_session_id'>): string {
  return `${agentChatPath(profile)}?${PANEL_PARAM}=${AGENT_PANEL}`;
}

export function agentChatPath(profile: Pick<AgentProfile, 'id' | 'chat_session_id'>): string {
  return profile.chat_session_id
    ? `/dashboard/sessions/${profile.chat_session_id}`
    : `/dashboard/agents/${profile.id}/chat`;
}
