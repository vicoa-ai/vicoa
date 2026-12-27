/**
 * What a machine's daemon (`vicoa/local_sessions`) has to import, and the helpers
 * the import lists share. The import itself runs in `session-import-queue.ts`.
 */

import type { MachineSummary } from '@/lib/backend-api';
import { machineHasCapability, type MachineCapabilitySource } from '@/lib/desktop-agent-scan';
import { isMachineOnline } from '@/lib/session-liveness';
import { getRpcClient } from '@/lib/ws-client';

export const SESSION_IMPORT_CAPABILITY = 'session-import';

/** Listing every project's sessions and reading one before it is imported. */
export const SESSION_HISTORY_CAPABILITY = 'session-history';

export function machineSupportsSessionImport(machine: MachineCapabilitySource): boolean {
  return machineHasCapability(machine, SESSION_IMPORT_CAPABILITY);
}

/** An older daemon can't list by project, and an offline one can't answer. */
export function canImportFrom(machine: MachineSummary, now: number = Date.now()): boolean {
  return isMachineOnline(machine, now) && machineSupportsSessionImport(machine);
}

export function canShowLocalSessionsOf(machine: MachineSummary, now: number = Date.now()): boolean {
  return isMachineOnline(machine, now) && machineHasCapability(machine, SESSION_HISTORY_CAPABILITY);
}

export interface ImportItem {
  machineId: string;
  agent: string;
  nativeId: string;
  /** The folder its project is linked to if the import creates that project. */
  projectDir?: string;
}

export function importKey({ machineId, agent, nativeId }: ImportItem): string {
  return `${machineId}:${agent}:${nativeId}`;
}

export interface ProjectAgent {
  agent: string;
  /** Apps it was run through ("T3 Code"), when the agent recorded one. */
  apps: string[];
  updatedAt: number;
  sessionCount: number;
}

export interface ImportableProject {
  id: string;
  name: string;
  projectDir: string;
  agents: ProjectAgent[];
  /** Newest first, up to `SESSIONS_PER_PROJECT` of each agent. */
  sessions: ImportItem[];
}

export const SESSIONS_PER_PROJECT = 20;

export interface ImportableSession extends ImportItem {
  title: string;
  app: string | null;
  updatedAt: number;
  /** The project it would join: null when the import would create it. */
  projectId: string | null;
  projectName: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function timeOf(value: unknown): number {
  return Date.parse(text(value)) || 0;
}

function parseItem(raw: Record<string, unknown>, machineId: string): ImportItem | null {
  const agent = text(raw.agent);
  const nativeId = text(raw.native_id);
  return agent && nativeId ? { machineId, agent, nativeId } : null;
}

export function parseProjects(result: Record<string, unknown>, machineId: string): ImportableProject[] {
  return records(result.projects).flatMap((raw) => {
    const id = text(raw.id);
    const projectDir = text(raw.project_dir);
    const sessions = records(raw.sessions).flatMap((session) => {
      const item = parseItem(session, machineId);
      return item ? [{ ...item, projectDir }] : [];
    });
    if (!id || sessions.length === 0) return [];
    return [
      {
        id,
        name: text(raw.name) || projectDir,
        projectDir,
        agents: records(raw.agents).map((entry) => ({
          agent: text(entry.agent),
          apps: strings(entry.apps),
          updatedAt: timeOf(entry.updated_at),
          sessionCount: Number(entry.session_count) || 0,
        })),
        sessions,
      },
    ];
  });
}

export function parseSessions(result: Record<string, unknown>, machineId: string): ImportableSession[] {
  return records(result.sessions).flatMap((raw) => {
    const item = parseItem(raw, machineId);
    if (!item) return [];
    return [
      {
        ...item,
        title: text(raw.title) || 'Untitled session',
        app: text(raw.app) || null,
        updatedAt: timeOf(raw.updated_at),
        projectId: text(raw.project_id) || null,
        projectName: text(raw.project_name) || null,
        ...(text(raw.project_dir) ? { projectDir: text(raw.project_dir) } : {}),
      },
    ];
  });
}

/** What the daemon says went wrong, in words for people. */
export class DaemonError extends Error {}

/** The daemon reports a failure as a result carrying `error`. */
function unwrap(result: Record<string, unknown>): Record<string, unknown> {
  if (typeof result.error === 'string') throw new DaemonError(result.error);
  return result;
}

/** Last used first. */
export async function listImportableProjects(machineId: string): Promise<ImportableProject[]> {
  const result = await getRpcClient(machineId).callRpc(machineId, 'list-local-projects', {
    limit: SESSIONS_PER_PROJECT,
  });
  return parseProjects(unwrap(result), machineId);
}

export async function listImportableSessions(
  machineId: string,
  projectId: string,
): Promise<ImportableSession[]> {
  const result = await getRpcClient(machineId).callRpc(machineId, 'list-local-sessions', {
    project_id: projectId,
  });
  return parseSessions(unwrap(result), machineId);
}

export async function listAllImportableSessions(machineId: string): Promise<ImportableSession[]> {
  const result = await getRpcClient(machineId).callRpc(machineId, 'list-local-sessions', {
    all_projects: true,
  });
  return parseSessions(unwrap(result), machineId);
}

export interface LocalMessage {
  /** Counted from the session's first message. */
  index: number;
  sender: 'user' | 'agent';
  content: string;
  createdAt: string;
  metadata: Record<string, unknown> | null;
}

export interface LocalTranscript {
  title: string;
  cwd: string | null;
  /** What it last ran with, in the agent's own ids. */
  config: Record<string, unknown>;
  messages: LocalMessage[];
  hasOlder: boolean;
  /** The Vicoa session it already is. */
  instanceId: string | null;
}

export function parseTranscript(result: Record<string, unknown>): LocalTranscript {
  const session = isRecord(result.session) ? result.session : {};
  return {
    title: text(session.title) || 'Untitled session',
    cwd: text(session.cwd) || null,
    config: isRecord(result.config) ? result.config : {},
    messages: records(result.messages).map((raw) => ({
      index: Number(raw.index) || 0,
      sender: raw.sender === 'user' ? 'user' : 'agent',
      content: text(raw.content),
      createdAt: text(raw.created_at),
      metadata: isRecord(raw.message_metadata) ? raw.message_metadata : null,
    })),
    hasOlder: result.has_more === true,
    instanceId: text(result.vicoa_instance_id) || null,
  };
}

/** The newest messages, or the ones before the message numbered `before`. */
export async function readLocalSession(item: ImportItem, before?: number): Promise<LocalTranscript> {
  const result = await getRpcClient(item.machineId).callRpc(item.machineId, 'read-local-session', {
    agent: item.agent,
    native_id: item.nativeId,
    ...(before === undefined ? {} : { before }),
  });
  return parseTranscript(unwrap(result));
}

/** The server gives the daemon 120 s for one import (`shared/websocket/rpc.py`). */
const IMPORT_TIMEOUT_MS = 125_000;

export async function importSession(item: ImportItem): Promise<string> {
  const result = await getRpcClient(item.machineId).callRpc(
    item.machineId,
    'import-local-session',
    {
      agent: item.agent,
      native_id: item.nativeId,
      ...(item.projectDir ? { project_dir: item.projectDir } : {}),
    },
    IMPORT_TIMEOUT_MS,
  );
  return text(unwrap(result).agent_instance_id);
}

export function sessionCount(project: ImportableProject): number {
  return project.agents.reduce((sum, agent) => sum + agent.sessionCount, 0);
}

function lastUsedAt(project: ImportableProject): number {
  return Math.max(...project.agents.map((agent) => agent.updatedAt));
}

export function sessionsToImport(project: ImportableProject): ImportItem[] {
  return project.sessions.slice(0, SESSIONS_PER_PROJECT);
}

export type AgentPick = ReadonlySet<string>;

export const ALL_AGENTS: AgentPick = new Set();

export function isPicked(pick: AgentPick, agent: string): boolean {
  return pick.size === 0 || pick.has(agent);
}

export function togglePick(pick: AgentPick, agent: string, agents: string[]): AgentPick {
  const next = new Set(pick);
  if (!next.delete(agent)) next.add(agent);
  return agents.every((each) => next.has(each)) ? ALL_AGENTS : next;
}

export function projectsOfAgents(
  projects: ImportableProject[],
  pick: AgentPick,
): ImportableProject[] {
  if (pick.size === 0) return projects;
  return projects
    .flatMap((project) => {
      const agents = project.agents.filter(({ agent }) => pick.has(agent));
      if (agents.length === 0) return [];
      return [{ ...project, agents, sessions: project.sessions.filter(({ agent }) => pick.has(agent)) }];
    })
    .sort((a, b) => lastUsedAt(b) - lastUsedAt(a));
}

export function matchesSearch(session: ImportableSession, query: string): boolean {
  const haystack = `${session.title} ${session.app ?? ''}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => haystack.includes(word));
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const RECENT_MS = 30 * DAY;

export function splitByAge(
  projects: ImportableProject[],
  now: number,
): { recent: ImportableProject[]; older: ImportableProject[] } {
  const isRecent = (project: ImportableProject) => now - lastUsedAt(project) <= RECENT_MS;
  return {
    recent: projects.filter(isRecent),
    older: projects.filter((project) => !isRecent(project)),
  };
}

export function agoLabel(at: number, now: number): string {
  const ms = Math.max(0, now - at);
  if (ms < MINUTE) return 'just now';
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)}m ago`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h ago`;
  const days = Math.floor(ms / DAY);
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

export function sessionsLabel(count: number): string {
  return `${count} ${count === 1 ? 'session' : 'sessions'}`;
}

export function projectSummary(project: ImportableProject, now: number): string {
  const total = sessionCount(project);
  const imported = sessionsToImport(project).length;
  const count = total > imported ? `Latest ${imported} of ${total} sessions` : sessionsLabel(total);
  const apps = new Set(project.agents.flatMap((agent) => agent.apps));
  return [count, ...apps, agoLabel(lastUsedAt(project), now)].join(' · ');
}
