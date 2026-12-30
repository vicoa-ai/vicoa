'use client';

// The Team row at the end of a project group: other people's open sessions in
// that project, collapsed by default (see team-sessions.ts). Styled as a
// sibling of the worktree sub-group rows — same indent, type and chevron — so
// a project reads as "my branches, then the team", one level deep either way.
//
// Collapsed it names no one: a label, a count, and a spinner while any of the
// sessions is working. Expanded it lists them most recently active first, as
// the same rows as your own; a row shows faces only when several people are in
// that session, like everywhere else in the list.

import { useState, type ReactNode } from 'react';
import { ChevronRight, Users } from 'lucide-react';

import { ShowMoreRow } from '@/components/dashboard/show-more-row';
import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import { TEAM_ROWS_SHOWN } from '@/components/dashboard/team-sessions';
import { Collapse } from '@/components/ui/collapse';
import type { AgentInstanceResponse } from '@/lib/backend-api';
import { cn } from '@/lib/utils';

export function TeamSubGroup({
  label,
  sessions,
  expanded,
  onToggle,
  working,
  renderSession,
}: {
  label: string;
  sessions: AgentInstanceResponse[];
  expanded: boolean;
  onToggle: () => void;
  /** Some session here is running right now. */
  working: boolean;
  renderSession: (instance: AgentInstanceResponse) => ReactNode;
}) {
  const [showAll, setShowAll] = useState(false);
  const rest = sessions.slice(TEAM_ROWS_SHOWN);

  return (
    <div>
      <button
        type="button"
        data-flip={`team:${label}`}
        onClick={onToggle}
        aria-expanded={expanded}
        className="group/label flex w-full cursor-pointer select-none items-center gap-1 py-0.5 pl-4.5 pr-2 text-left"
      >
        <Users className="mx-px h-3 w-3 shrink-0 text-muted-foreground/60" />
        <span className="truncate text-[11px] font-light text-muted-foreground/60">{label}</span>
        <span className="shrink-0 text-[11px] font-light text-muted-foreground/40">· {sessions.length}</span>
        <ChevronRight
          className={cn(
            'h-3 w-3 shrink-0 text-muted-foreground/50 transition-transform group-hover/label:text-muted-foreground',
            expanded && 'rotate-90',
          )}
        />
        {!expanded && working && (
          <span className="ml-auto flex shrink-0 items-center text-muted-foreground" aria-label="Working" title="Working">
            <WorkingSpinner size={13} />
          </span>
        )}
      </button>
      <Collapse open={expanded}>{() => (
        <div className="space-y-0.5 pl-3.5">
          {sessions.slice(0, TEAM_ROWS_SHOWN).map(renderSession)}
          <Collapse open={showAll}>{() => <div className="space-y-0.5">{rest.map(renderSession)}</div>}</Collapse>
          {rest.length > 0 && (
            <ShowMoreRow
              under="session"
              hiddenCount={rest.length}
              open={showAll}
              onToggle={() => setShowAll(!showAll)}
            />
          )}
        </div>
      )}</Collapse>
    </div>
  );
}
