import type { SessionHistoryItem } from '@/lib/backend-api';
import { agentHomeOf } from '@/lib/agent-chat-paths';
import { commandAgentId } from '@/lib/command-agent';
import { parseUTCTimestamp } from '@/lib/message-grouping';
import { importKey, type ImportableSession } from '@/lib/session-import';
import type { ImportState } from '@/lib/session-import-queue';
import { getSessionTitle } from '@/components/dashboard/session-display';

export type HistoryShow = 'all' | 'archived' | 'not-imported';

export interface HistoryFilter {
  projectId: string | null;
  show: HistoryShow;
  /** A catalog agent id. */
  agent: string | null;
  /** One of the user's own agents, instead. */
  agentProfileId: string | null;
  search: string;
}

export interface HistoryRow {
  key: string;
  title: string;
  agentName: string | null;
  agentProfileId: string | null;
  projectId: string | null;
  fallbackProjectName: string | null;
  activeAt: number;
  instanceId: string | null;
  local: ImportableSession | null;
  importing: boolean;
}

function basename(path: string): string {
  return path.replace(/\/+$/, '').split('/').pop() ?? '';
}

/** Shown until the project is known, or for want of one. */
function placeOf({ project, is_scheduled }: SessionHistoryItem): string | null {
  if (agentHomeOf(project, null)) return is_scheduled ? 'Schedule' : null;
  return project ? basename(project) : null;
}

function serverRow(item: SessionHistoryItem, key: string): HistoryRow {
  return {
    key,
    title: getSessionTitle(item),
    agentName: item.agent_type_name,
    agentProfileId: item.agent_profile_id,
    projectId: item.project_id,
    fallbackProjectName: placeOf(item),
    activeAt: parseUTCTimestamp(item.last_active_at).getTime(),
    instanceId: item.id,
    local: null,
    importing: false,
  };
}

function localRow(session: ImportableSession, state: ImportState | undefined): HistoryRow {
  return {
    key: importKey(session),
    title: session.title,
    agentName: session.agent,
    agentProfileId: null,
    projectId: session.projectId,
    fallbackProjectName: session.projectName,
    activeAt: session.updatedAt,
    instanceId: state?.phase === 'done' ? state.instanceId : null,
    local: session,
    importing: state?.phase === 'importing',
  };
}

function matches(session: ImportableSession, filter: HistoryFilter): boolean {
  if (filter.projectId !== null && session.projectId !== filter.projectId) return false;
  if (filter.agent !== null && session.agent !== filter.agent) return false;
  const shown = [session.title, session.app, filter.projectId === null ? session.projectName : null];
  const haystack = shown.filter(Boolean).join(' ').toLowerCase();
  return filter.search
    .toLowerCase()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}

export function historyRows(
  items: SessionHistoryItem[],
  serverHasMore: boolean,
  local: ImportableSession[],
  imports: ReadonlyMap<string, ImportState>,
  filter: HistoryFilter,
): HistoryRow[] {
  const keyOfImported = new Map<string, string>();
  for (const [key, state] of imports) {
    if (state.phase === 'done') keyOfImported.set(state.instanceId, key);
  }
  const fromServer = items.map((item) => serverRow(item, keyOfImported.get(item.id) ?? item.id));
  const known = new Set(items.flatMap((item) => [item.id, item.native_session_id]));
  const oldestLoaded = serverHasMore ? Math.min(...fromServer.map((row) => row.activeAt)) : -Infinity;
  const fromMachines =
    filter.show === 'archived' || filter.agentProfileId !== null
      ? []
      : local
          .filter((session) => matches(session, filter) && !known.has(session.nativeId))
          .map((session) => localRow(session, imports.get(importKey(session))))
          .filter(
            ({ activeAt, instanceId }) =>
              activeAt >= oldestLoaded &&
              (instanceId === null || (filter.show === 'all' && !known.has(instanceId))),
          );
  return [...fromServer, ...fromMachines].sort((a, b) => b.activeAt - a.activeAt);
}

const DAY = 86_400_000;

export interface HistoryDay {
  label: string;
  rows: HistoryRow[];
}

export function groupByDay(rows: HistoryRow[], now: number): HistoryDay[] {
  const today = new Date(now);
  const daysBack = (days: number) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - days).getTime();
  const days = [
    { label: 'Today', from: daysBack(0) },
    { label: 'Yesterday', from: daysBack(1) },
    { label: 'Last 7 days', from: daysBack(6) },
    { label: 'Last 30 days', from: daysBack(29) },
    { label: 'Older', from: -Infinity },
  ];
  return days
    .map(({ label, from }, index) => {
      const before = index === 0 ? Infinity : days[index - 1].from;
      return { label, rows: rows.filter((row) => row.activeAt >= from && row.activeAt < before) };
    })
    .filter((day) => day.rows.length > 0);
}

export function shortAge(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  if (now - at <= 30 * DAY) return `${Math.floor((now - at) / DAY)}d`;
  const date = new Date(at);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

export type ServerNamesByAgentId = Map<string, string[]>;

export function historyAgents(serverNames: string[], local: ImportableSession[]): ServerNamesByAgentId {
  const agents: ServerNamesByAgentId = new Map();
  for (const name of serverNames) {
    const id = commandAgentId(null, name);
    agents.set(id, [...(agents.get(id) ?? []), name]);
  }
  for (const { agent } of local) if (!agents.has(agent)) agents.set(agent, []);
  return new Map([...agents].sort(([a], [b]) => a.localeCompare(b)));
}
