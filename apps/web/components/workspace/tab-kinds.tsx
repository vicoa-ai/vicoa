'use client';

import type { ComponentType } from 'react';
import { CalendarClock, FileDiff, GitCompareArrows, ListTodo, ListTree, Pin, Terminal as TerminalIcon } from 'lucide-react';
import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { FileTypeIcon } from '@/components/files-git-panel/file-type-icon';
import { gitStatusColor } from '@/components/files-git-panel/files-tab';
import { basename } from '@/components/files-git-panel/panel-parts';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { useMessageStoreEntry } from '@/lib/hooks/use-message-store-entry';
import { useReferenceInfo } from '@/lib/use-reference-info';
import type { Tab, TabKind, TabRef } from '@/lib/workspace/layout';
import { cn } from '@/lib/utils';
import { AutomationTabBody, ChangesTabBody, ChatTabBody, FilesTabBody, FileTabBody, TaskTabBody, TerminalTabBody } from './tab-bodies';
import { useWorkspace } from './workspace-context';

export interface TabBodyProps {
  tab: Tab;
  /** Where a chat puts its actions: the right end of its group's strip. */
  actionsContainer: HTMLElement | null;
}

export interface TabKindDef {
  /** Icon + title as the strip shows them. */
  Label: ComponentType<{ tab: Tab }>;
  /** What the group shows while the tab is active. */
  Body: ComponentType<TabBodyProps>;
  /** The tab has a close button (a chat doesn't yet: one per workspace). */
  closable: boolean;
}

const ICON = 'h-3.5 w-3.5 shrink-0 text-muted-foreground';

/** What the sidebar would call a session: its name, else its folder, else the
 *  agent. */
export function useSessionLabel(instanceId: string): { title: string; agentTypeName: string | null; pinned: boolean } {
  const entry = useMessageStoreEntry(instanceId);
  const { recentInstances } = useAgentDashboard();
  const row = entry?.instance ?? recentInstances.find((r) => r.id === instanceId) ?? null;
  const agentTypeName = row?.agent_type_name ?? null;
  const folder = row?.project ? basename(row.project.replace(/\/+$/, '')) : '';
  const title = row?.name || folder || agentTypeName || 'Code agent';
  return { title, agentTypeName, pinned: !!row?.pinned_at };
}

function ChatLabel({ tab }: { tab: Tab }) {
  const instanceId = tab.ref.kind === 'chat' ? tab.ref.instanceId : '';
  const { title, agentTypeName, pinned } = useSessionLabel(instanceId);
  return (
    <>
      <AgentTypeIcon agentTypeName={agentTypeName} size={14} whiteForOpenAI />
      {pinned && <Pin className={ICON} />}
      <span className="min-w-0 truncate">{title}</span>
    </>
  );
}

function ChangesLabel() {
  const { changedStatus } = useWorkspace();
  return (
    <>
      <GitCompareArrows className={ICON} />
      <span className="min-w-0 truncate">Changes</span>
      {changedStatus.size > 0 && <span className="shrink-0 text-muted-foreground">{changedStatus.size}</span>}
    </>
  );
}

function FilesLabel() {
  return (
    <>
      <ListTree className={ICON} />
      <span className="min-w-0 truncate">Files</span>
    </>
  );
}

function FileLabel({ tab }: { tab: Tab }) {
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

function TerminalLabel({ tab }: { tab: Tab }) {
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

function TaskLabel({ tab }: { tab: Tab }) {
  const { info } = useReferenceInfo('task', tab.ref.kind === 'task' ? tab.ref.taskId : '');
  return (
    <>
      <ListTodo className={ICON} />
      {info?.identifier && <span className="shrink-0 text-muted-foreground">{info.identifier}</span>}
      <span className="min-w-0 truncate">{info?.title ?? 'Task'}</span>
    </>
  );
}

function AutomationLabel({ tab }: { tab: Tab }) {
  const { info } = useReferenceInfo('automation', tab.ref.kind === 'automation' ? tab.ref.automationId : '');
  return (
    <>
      <CalendarClock className={ICON} />
      <span className="min-w-0 truncate">{info?.title ?? 'Automation'}</span>
    </>
  );
}

/** Every kind of tab, in one place: the shell and the strips never branch on
 *  a kind themselves. */
export const TAB_KINDS: Record<TabKind, TabKindDef> = {
  chat: { Label: ChatLabel, Body: ChatTabBody, closable: false },
  changes: { Label: ChangesLabel, Body: ChangesTabBody, closable: true },
  files: { Label: FilesLabel, Body: FilesTabBody, closable: true },
  file: { Label: FileLabel, Body: FileTabBody, closable: true },
  terminal: { Label: TerminalLabel, Body: TerminalTabBody, closable: true },
  task: { Label: TaskLabel, Body: TaskTabBody, closable: true },
  automation: { Label: AutomationLabel, Body: AutomationTabBody, closable: true },
};

export function tabKind(ref: TabRef): TabKindDef {
  return TAB_KINDS[ref.kind];
}
