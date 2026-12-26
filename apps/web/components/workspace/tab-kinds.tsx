'use client';

import type { ComponentType } from 'react';
import {
  FileDiff,
  Files as FilesIcon,
  ListTodo,
  MessageCircle,
  Pin,
  Terminal as TerminalIcon,
} from 'lucide-react';
import { AutomationIcon } from '@/components/dashboard/automation-icon';
import { awaitsUser } from '@/lib/started-sessions';
import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { getSessionTitle } from '@/components/dashboard/session-display';
import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import { FileTypeIcon } from '@/components/files-git-panel/file-type-icon';
import { gitStatusColor } from '@/components/files-git-panel/files-tab';
import { basename } from '@/components/files-git-panel/panel-parts';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { useMessageStoreEntry } from '@/lib/hooks/use-message-store-entry';
import { useNow } from '@/lib/hooks/use-session-liveness';
import { isReachable, resolveLiveState } from '@/lib/session-liveness';
import { isWithinResumeGrace } from '@/lib/session-resume';
import { useReferenceInfo } from '@/lib/use-reference-info';
import { agentPrincipal, useAgentProfiles } from '@/lib/use-agent-profiles';
import type { Tab, TabKind, TabRef } from '@/lib/workspace/layout';
import { cn } from '@/lib/utils';
import { BrowserLabel, BrowserTabBody } from './browser-tab';
import { NewChatTabBody } from './new-chat';
import {
  AutomationTabBody,
  ChangesTabBody,
  ChatTabBody,
  FilesTabBody,
  FileTabBody,
  SessionTabBody,
  TaskTabBody,
  TerminalTabBody,
} from './tab-bodies';
import { TasksTabBody } from './tasks-tab';
import { useWorkspace } from './workspace-context';

export interface TabBodyProps {
  tab: Tab;
  /** Where a chat puts its actions: the right end of its group's strip. */
  actionsContainer: HTMLElement | null;
}

export interface TabLabelProps {
  tab: Tab;
  /** Drawn as the group's title (one chat alone), not as a tab. */
  titleMode?: boolean;
}

export interface TabKindDef {
  /** Icon + title as the strip shows them. */
  Label: ComponentType<TabLabelProps>;
  /** What the group shows while the tab is active. */
  Body: ComponentType<TabBodyProps>;
  /** A group's tabs of this kind share one Body, which stays mounted from one
   *  of them to the next. */
  sharedBody?: boolean;
}

const ICON = 'h-3.5 w-3.5 shrink-0 text-muted-foreground';

/** What the sidebar would call a session: its name, else its folder, else the
 *  agent. */
export function useSessionLabel(instanceId: string) {
  const entry = useMessageStoreEntry(instanceId);
  const { recentInstances } = useAgentDashboard();
  const listed = recentInstances.find((r) => r.id === instanceId) ?? null;
  const row = entry?.instance ?? listed;
  const agentTypeName = row?.agent_type_name ?? null;
  // The sidebar row's title, so a chat reads the same in both places: its
  // name, else its latest message. The list row carries the latest message;
  // the loaded chat, a rename made in it. A session the sidebar doesn't list
  // has no row to match, and reads as its folder.
  const folder = row?.project ? basename(row.project.replace(/\/+$/, '')) : '';
  const title = listed
    ? getSessionTitle({ ...listed, name: row?.name || listed.name })
    : row?.name || folder || agentTypeName || 'Code agent';
  // Status as the sidebar shows it: the list row takes live updates for every
  // session, the loaded chat only for those on screen.
  const statusRow = listed ?? entry?.instance ?? null;
  const now = useNow();
  const live = isWithinResumeGrace(instanceId, now) ? 'live' : resolveLiveState(statusRow, undefined, now);
  // Someone else's session: waiting on its owner, not on us.
  const foreign = !!listed?.owner || entry?.instance?.is_owner === false;
  // A session started from a saved agent wears that agent's face.
  const { byId: profiles } = useAgentProfiles();
  const profileId = row?.agent_profile_id ?? null;
  return {
    title,
    agentTypeName,
    profile: profileId ? (profiles.get(profileId) ?? null) : null,
    pinned: !!row?.pinned_at,
    working: statusRow?.status === 'ACTIVE' && isReachable(live),
    unread: !!statusRow && awaitsUser(statusRow) && !foreign,
  };
}

function ChatLabel({ tab, titleMode }: TabLabelProps) {
  const instanceId = tab.ref.kind === 'chat' || tab.ref.kind === 'session' ? tab.ref.instanceId : '';
  const { title, agentTypeName, profile, pinned, working, unread } = useSessionLabel(instanceId);
  // As a title the chat reads as its header always has; as a tab it shows
  // what the sidebar row would, after the title: working, or waiting with a
  // blue dot.
  const status = !titleMode;
  return (
    <>
      {profile ? (
        // Provenance, not a live link: the config chips stay the authority on
        // what it runs, and the two diverge once the model is switched.
        <span title={profile.system_prompt || undefined} className="flex shrink-0 items-center gap-1.5">
          <PrincipalAvatar principal={agentPrincipal(profile)} size="xs" />
          {titleMode && <span className="max-w-[10rem] truncate text-xs text-muted-foreground">{profile.name}</span>}
        </span>
      ) : (
        <AgentTypeIcon agentTypeName={agentTypeName} size={14} whiteForOpenAI />
      )}
      {pinned && <Pin className={ICON} />}
      <span className="min-w-0 truncate">{title}</span>
      {status && working && (
        <span className="flex shrink-0 text-muted-foreground" aria-label="Working" title="Working">
          <WorkingSpinner size={13} />
        </span>
      )}
      {status && !working && unread && (
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400" aria-label="Awaiting input" title="Awaiting input" />
      )}
    </>
  );
}

function NewChatLabel() {
  return (
    <>
      <MessageCircle className={ICON} />
      <span className="min-w-0 truncate">New chat</span>
    </>
  );
}

function ChangesLabel() {
  const { changedStatus } = useWorkspace();
  return (
    <>
      <FileDiff className={ICON} />
      <span className="min-w-0 truncate">Changes</span>
      {changedStatus.size > 0 && <span className="shrink-0 text-muted-foreground">{changedStatus.size}</span>}
    </>
  );
}

function FilesLabel() {
  return (
    <>
      <FilesIcon className={ICON} />
      <span className="min-w-0 truncate">Files</span>
    </>
  );
}

function FileLabel({ tab }: TabLabelProps) {
  const { changedStatus } = useWorkspace();
  if (tab.ref.kind !== 'file') return null;
  const name = basename(tab.ref.path);
  return (
    <>
      {tab.ref.mode === 'diff' ? <FileDiff className={ICON} /> : <FileTypeIcon fileName={name} size={14} />}
      <span className={cn('min-w-0 truncate', gitStatusColor(changedStatus.get(tab.ref.path)), tab.preview && 'italic')}>
        {name}
      </span>
    </>
  );
}

function TerminalLabel({ tab }: TabLabelProps) {
  const { layout } = useWorkspace();
  // Numbered in the order they were opened, like the panel's tabs were.
  const ids: string[] = [];
  const walk = (node: typeof layout.root): void => {
    if (node.type === 'split') node.children.forEach(walk);
    else for (const t of node.tabs) if (t.ref.kind === 'terminal') ids.push(t.id);
  };
  walk(layout.root);
  const index = ids.indexOf(tab.id);
  return (
    <>
      <TerminalIcon className={ICON} />
      <span className="min-w-0 truncate">{index > 0 ? `Terminal ${index + 1}` : 'Terminal'}</span>
    </>
  );
}

function TasksLabel() {
  return (
    <>
      {/* The sidebar's Tasks icon. */}
      <ListTodo className={ICON} />
      <span className="min-w-0 truncate">Tasks</span>
    </>
  );
}

function TaskLabel({ tab }: TabLabelProps) {
  const { info } = useReferenceInfo('task', tab.ref.kind === 'task' ? tab.ref.taskId : '');
  return (
    <>
      <ListTodo className={ICON} />
      {info?.identifier && <span className="shrink-0 text-muted-foreground">{info.identifier}</span>}
      <span className="min-w-0 truncate">{info?.title ?? 'Task'}</span>
    </>
  );
}

function AutomationLabel({ tab }: TabLabelProps) {
  const { info } = useReferenceInfo('automation', tab.ref.kind === 'automation' ? tab.ref.automationId : '');
  return (
    <>
      <AutomationIcon className={ICON} />
      <span className="min-w-0 truncate">{info?.title ?? 'Automation'}</span>
    </>
  );
}

/** Every kind of tab, in one place: the shell and the strips never branch on
 *  a kind themselves. */
export const TAB_KINDS: Record<TabKind, TabKindDef> = {
  chat: { Label: ChatLabel, Body: ChatTabBody },
  'new-chat': { Label: NewChatLabel, Body: NewChatTabBody },
  changes: { Label: ChangesLabel, Body: ChangesTabBody },
  files: { Label: FilesLabel, Body: FilesTabBody },
  tasks: { Label: TasksLabel, Body: TasksTabBody },
  file: { Label: FileLabel, Body: FileTabBody, sharedBody: true },
  terminal: { Label: TerminalLabel, Body: TerminalTabBody },
  browser: { Label: BrowserLabel, Body: BrowserTabBody },
  task: { Label: TaskLabel, Body: TaskTabBody },
  automation: { Label: AutomationLabel, Body: AutomationTabBody },
  session: { Label: ChatLabel, Body: SessionTabBody },
};

export function tabKind(ref: TabRef): TabKindDef {
  return TAB_KINDS[ref.kind];
}

export function bodyKey(tab: Tab): string {
  return tabKind(tab.ref).sharedBody ? tab.ref.kind : tab.id;
}
