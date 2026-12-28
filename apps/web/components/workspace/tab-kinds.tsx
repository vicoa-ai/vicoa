'use client';

import type { ComponentType } from 'react';
import {
  Bot,
  Clock,
  FileDiff,
  Files as FilesIcon,
  ListTodo,
  MessageCircle,
  Pin,
  Terminal as TerminalIcon,
} from 'lucide-react';
import { AutomationIcon } from '@/components/dashboard/automation-icon';
import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import { FileTypeIcon } from '@/components/files-git-panel/file-type-icon';
import { gitStatusColor } from '@/components/files-git-panel/files-tab';
import { basename } from '@/components/files-git-panel/panel-parts';
import { useReferenceInfo } from '@/lib/use-reference-info';
import { agentPrincipal } from '@/lib/use-agent-profiles';
import type { Tab, TabKind, TabRef } from '@/lib/workspace/layout';
import { cn } from '@/lib/utils';
import { AgentTabBody } from './agent-tab';
import { BrowserLabel, BrowserTabBody } from './browser-tab';
import { HistoryTabBody } from './history-tab';
import { LocalSessionTabBody } from './local-session-tab';
import { NewChatTabBody } from './new-chat';
import { SessionMarks } from './session-marks';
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
import { useSessionLabel } from './use-session-label';
import { useWorkspaceAgent } from './use-workspace-agent';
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

function ChatLabel({ tab, titleMode }: TabLabelProps) {
  const instanceId = tab.ref.kind === 'chat' || tab.ref.kind === 'session' ? tab.ref.instanceId : '';
  const { title, agentTypeName, profile, pinned, working, unread } = useSessionLabel(instanceId);
  if (profile?.chat_session_id === instanceId) {
    return (
      <>
        <PrincipalAvatar principal={agentPrincipal(profile)} size="xs" className={titleMode ? 'size-[18px]' : undefined} />
        <span className={cn('min-w-0 truncate', tab.preview && 'italic')}>{profile.name}</span>
        {!titleMode && <SessionMarks working={working} unread={unread} />}
      </>
    );
  }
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
      <span className={cn('min-w-0 truncate', tab.preview && 'italic')}>{title}</span>
      {!titleMode && <SessionMarks working={working} unread={unread} />}
    </>
  );
}

function NewChatLabel() {
  const { agent } = useWorkspaceAgent();
  return (
    <>
      {agent ? <PrincipalAvatar principal={agentPrincipal(agent)} size="xs" /> : <MessageCircle className={ICON} />}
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

function HistoryLabel() {
  return (
    <>
      <Clock className={ICON} />
      <span className="min-w-0 truncate">History</span>
    </>
  );
}

function AgentLabel() {
  return (
    <>
      <Bot className={ICON} />
      <span className="min-w-0 truncate">Agent</span>
    </>
  );
}

function LocalSessionLabel({ tab }: TabLabelProps) {
  if (tab.ref.kind !== 'local-session') return null;
  return (
    <>
      <AgentTypeIcon agentTypeName={tab.ref.agent} size={14} whiteForOpenAI />
      <span className={cn('min-w-0 truncate', tab.preview && 'italic')}>{tab.ref.title}</span>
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
  history: { Label: HistoryLabel, Body: HistoryTabBody },
  agent: { Label: AgentLabel, Body: AgentTabBody },
  'local-session': { Label: LocalSessionLabel, Body: LocalSessionTabBody },
};

export function tabKind(ref: TabRef): TabKindDef {
  return TAB_KINDS[ref.kind];
}

export function bodyKey(tab: Tab): string {
  return tabKind(tab.ref).sharedBody ? tab.ref.kind : tab.id;
}
