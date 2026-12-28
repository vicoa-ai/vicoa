'use client';

import { useState, type ReactNode } from 'react';
import { ChevronRight, Pause, Plus, Settings } from 'lucide-react';

import {
  SessionActionContextMenuItems,
  SessionActionsMenu,
  buildSessionActions,
} from '@/components/dashboard/session-actions-menu';
import { ShowMoreRow } from '@/components/dashboard/show-more-row';
import { RollupMarks } from '@/components/dashboard/workspace-rollup-mark';
import { buttonVariants } from '@/components/ui/button';
import { Collapse } from '@/components/ui/collapse';
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import type { AgentRow } from '@/lib/agent-sidebar';
import type { AgentInstanceResponse, AgentProfile } from '@/lib/backend-api';
import { agentPrincipal } from '@/lib/use-agent-profiles';
import { cn } from '@/lib/utils';
import { rollupOf } from '@/lib/workspace/rollup';

const SHOWN_AT_FIRST = 5;
const GROUP_KEY = 'agents';
const ITEM_SELECTED = 'bg-foreground/[0.08] dark:bg-foreground/10 text-foreground';

const chatAndSessions = ({ chat, sessions }: AgentRow) => (chat ? [chat, ...sessions] : sessions);

export function SidebarAgents({
  rows,
  loadingSessions,
  selectedSessionId,
  selectedAgentId,
  now,
  isCollapsed,
  onToggle,
  onOpen,
  onNewChat,
  onShowSettings,
  onDelete,
  onNewAgent,
  renderSession,
}: {
  rows: readonly AgentRow[];
  loadingSessions: boolean;
  selectedSessionId: string | null | undefined;
  /** The agent whose chat is on screen before it has a session. */
  selectedAgentId: string | null;
  now: number;
  isCollapsed: (key: string, byDefault: boolean) => boolean;
  onToggle: (key: string, byDefault: boolean) => void;
  onOpen: (row: AgentRow) => void;
  onNewChat: (row: AgentRow) => void;
  onShowSettings: (profile: AgentProfile) => void;
  onDelete: (profile: AgentProfile) => void;
  onNewAgent: () => void;
  renderSession: (session: AgentInstanceResponse) => ReactNode;
}) {
  const [showsAll, setShowsAll] = useState(false);
  const folded = isCollapsed(GROUP_KEY, false);
  const isOpenChat = ({ profile }: AgentRow) =>
    profile.id === selectedAgentId || (!!selectedSessionId && selectedSessionId === profile.chat_session_id);
  const startedOpenSession = ({ sessions }: AgentRow) => sessions.some(({ id }) => id === selectedSessionId);
  const first = rows.slice(0, SHOWN_AT_FIRST);
  const rest = rows.slice(SHOWN_AT_FIRST);
  const hidden = showsAll ? [] : rest.filter((row) => !isOpenChat(row) && !startedOpenSession(row));

  const agent = (row: AgentRow) => {
    const foldKey = `agent::${row.profile.id}`;
    const sessionsFolded = isCollapsed(foldKey, true);
    const isOpen = row.sessions.length > 0 && !sessionsFolded;
    return (
      <div key={row.profile.id}>
        <AgentHeader
          row={row}
          now={now}
          folded={sessionsFolded}
          selected={isOpenChat(row) || (sessionsFolded && startedOpenSession(row))}
          onToggle={() => onToggle(foldKey, true)}
          onOpen={() => onOpen(row)}
          onNewChat={() => onNewChat(row)}
          onShowSettings={() => onShowSettings(row.profile)}
          onDelete={() => onDelete(row.profile)}
        />
        <Collapse open={isOpen}>{() => (
          // The line stands under the middle of the avatar.
          <div className="mb-1 ml-[19px] mt-0.5 space-y-0.5 border-l border-border pl-0.5">
            {row.sessions.map(renderSession)}
          </div>
        )}</Collapse>
      </div>
    );
  };

  return (
    <div className="pb-1">
      <div className="group/label relative flex items-center justify-between py-1 pl-3">
        <button
          type="button"
          onClick={() => onToggle(GROUP_KEY, false)}
          aria-expanded={!folded}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 self-stretch text-left text-xs font-light text-muted-foreground/70"
        >
          Agents
          <ChevronRight
            className={cn(
              'size-3.5 text-muted-foreground/50 transition-transform group-hover/label:text-muted-foreground',
              !folded && 'rotate-90',
            )}
          />
        </button>
        {folded && <Marks sessions={rows.flatMap(chatAndSessions)} now={now} className="mr-1.5" />}
        <button
          type="button"
          title="New agent"
          aria-label="New agent"
          onClick={onNewAgent}
          className="mr-1 flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-foreground/[0.06] hover:text-foreground dark:hover:bg-foreground/10"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
      <Collapse open={!folded}>{() => (
        // Made anew once the sessions are in, so they are there at once rather
        // than folding open on every load.
        <div key={String(loadingSessions)} className="space-y-0.5">
          {first.map(agent)}
          {rest.map((row) => (
            <Collapse key={row.profile.id} open={!hidden.includes(row)}>
              {() => agent(row)}
            </Collapse>
          ))}
          {(hidden.length > 0 || (showsAll && rest.length > 0)) && (
            <ShowMoreRow
              under="agent"
              hiddenCount={hidden.length}
              open={showsAll}
              onToggle={() => setShowsAll(!showsAll)}
            >
              <Marks sessions={hidden.flatMap(chatAndSessions)} now={now} />
            </ShowMoreRow>
          )}
        </div>
      )}</Collapse>
    </div>
  );
}

function AgentHeader({
  row,
  now,
  folded,
  selected,
  onToggle,
  onOpen,
  onNewChat,
  onShowSettings,
  onDelete,
}: {
  row: AgentRow;
  now: number;
  folded: boolean;
  selected: boolean;
  onToggle: () => void;
  onOpen: () => void;
  onNewChat: () => void;
  onShowSettings: () => void;
  onDelete: () => void;
}) {
  const { profile, sessions } = row;
  const paused = !!profile.paused_at;
  const menu = {
    extraActions: [
      { label: 'New chat', icon: Plus, onClick: onNewChat },
      { label: 'Settings', icon: Settings, onClick: onShowSettings },
    ],
    onDelete: profile.can_edit === false ? undefined : onDelete,
  };
  const foldLabel = folded ? 'Show the sessions it started' : 'Hide the sessions it started';
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div data-flip={`agent:${profile.id}`} className="group/label relative">
          <div
            onClick={onOpen}
            className={cn(
              buttonVariants({ variant: 'subtle' }),
              'flex h-auto w-full justify-between gap-1 pl-3 pr-2 py-1.5 text-left ring-ring/50 has-[[data-row-title]:focus-visible]:ring-[1px]',
              selected && ITEM_SELECTED,
            )}
          >
            <span className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                data-row-title=""
                className={cn(
                  'flex min-w-0 cursor-pointer items-center gap-[5px] text-left outline-none transition-opacity',
                  paused && 'opacity-45',
                )}
              >
                <PrincipalAvatar principal={agentPrincipal(profile)} size="xs" className="-ml-[3px] size-[22px] text-[18px]" />
                <span className="truncate text-[0.8rem] font-normal text-foreground">{profile.name}</span>
              </button>
              <Collapse axis="x" open={sessions.length > 0} className="shrink-0">
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggle();
                  }}
                  aria-expanded={!folded}
                  aria-label={foldLabel}
                  title={foldLabel}
                  className="flex cursor-pointer items-center py-[3px]"
                >
                  <ChevronRight
                    className={cn(
                      'size-3.5 text-muted-foreground/50 transition-transform group-hover/label:text-muted-foreground',
                      !folded && 'rotate-90',
                    )}
                  />
                </button>
              </Collapse>
            </span>
            <span className="flex shrink-0 items-center gap-1.5 pl-2 transition-opacity group-hover/label:opacity-0">
              <Marks sessions={folded ? chatAndSessions(row) : row.chat ? [row.chat] : []} count={folded ? sessions.length : 0} now={now} />
              {paused && <Pause className="size-3 text-muted-foreground" aria-label="Paused" />}
            </span>
          </div>
          <div className="absolute right-1 top-1/2 flex -translate-y-1/2 opacity-0 transition-opacity group-hover/label:opacity-100 has-[:focus-visible]:opacity-100 has-[[data-state=open]]:opacity-100">
            <SessionActionsMenu {...menu} className="h-5 w-5 p-0" />
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="font-mono">
        <SessionActionContextMenuItems actions={buildSessionActions(menu)} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

function Marks({
  sessions,
  count = 0,
  now,
  className,
}: {
  sessions: readonly AgentInstanceResponse[];
  count?: number;
  now: number;
  className?: string;
}) {
  const rollup = { ...rollupOf(sessions, now), count };
  if (!rollup.working && !rollup.unread && count === 0) return null;
  return (
    <span className={cn('flex items-center gap-1.5', className)}>
      <RollupMarks rollup={rollup} />
    </span>
  );
}
