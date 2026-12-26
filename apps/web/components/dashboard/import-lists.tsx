'use client';


import { useRef, useState, type ReactNode, type TransitionEvent } from 'react';
import { ChevronDown } from 'lucide-react';

import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { BeforeChange } from '@/components/ui/before-change';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapse } from '@/components/ui/collapse';
import { FlipList } from '@/components/ui/flip-list';
import { RollingNumber } from '@/components/ui/rolling-number';
import { StartEllipsisText } from '@/components/ui/start-ellipsis-text';
import { TextSwap } from '@/components/ui/swap';
import {
  agoLabel,
  projectSummary,
  sessionsLabel,
  splitByAge,
  type ImportableProject,
  type ImportableSession,
} from '@/lib/session-import';
import { cn } from '@/lib/utils';

const MAX_GLIDING_ROWS = 6;

const ROW =
  'flex cursor-pointer items-center gap-3 px-4 transition-colors hover:bg-foreground/[0.03]';

function toggled(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (!next.delete(id)) next.add(id);
  return next;
}

function ListFrame({
  label,
  ids,
  shownIds = ids,
  typing = false,
  selected,
  onChange,
  children,
}: {
  label: ReactNode;
  /** Every row, folded away or not: what "Clear" unticks. */
  ids: string[];
  /** The rows "Select all" ticks, when some are folded away. */
  shownIds?: string[];
  /** The rows follow what is being typed, so they don't glide. */
  typing?: boolean;
  selected: ReadonlySet<string>;
  onChange: (next: ReadonlySet<string>) => void;
  children: ReactNode;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const spaceRef = useRef<HTMLDivElement>(null);
  const allSelected = shownIds.every((id) => selected.has(id));
  const order = ids.join();
  const keepSpace = (height: number) => {
    const space = spaceRef.current;
    if (space && height > space.offsetHeight) space.style.minHeight = `min(${height}px, 45vh)`;
  };
  const toggleAll = () => {
    const next = new Set(selected);
    if (allSelected) for (const id of ids) next.delete(id);
    else for (const id of shownIds) next.add(id);
    onChange(next);
  };
  return (
    <div className="flex min-h-0 flex-col gap-2">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        {typeof label === 'string' ? <span>{label}</span> : label}
        {ids.length > 0 && (
          <button
            type="button"
            onClick={toggleAll}
            className="cursor-pointer transition-colors hover:text-foreground"
          >
            <TextSwap>{allSelected ? 'Clear' : 'Select all'}</TextSwap>
          </button>
        )}
      </div>
      {/* Keeps its height when a filter leaves fewer rows, so the picker and the
          buttons stay under the pointer. Goes before the list, which then measures
          where its rows end up. */}
      <BeforeChange of={order} read={() => spaceRef.current?.offsetHeight ?? 0} play={keepSpace} />
      <div ref={spaceRef} className="flex min-h-0 flex-col">
        <div
          ref={listRef}
          className="custom-scrollbar max-h-[45vh] min-h-0 overflow-y-auto rounded-xl border border-border/60 bg-foreground/[0.03]"
        >
          <FlipList listRef={listRef} order={order} most={MAX_GLIDING_ROWS} when={() => !typing}>
            {children}
          </FlipList>
        </div>
      </div>
    </div>
  );
}

function ProjectRow({
  project,
  now,
  checked,
  onToggle,
}: {
  project: ImportableProject;
  now: number;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <label data-flip={project.id} className={cn(ROW, 'py-2.5')}>
      <Checkbox checked={checked} onChange={onToggle} />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="max-w-[65%] shrink-0 truncate text-[13px] text-foreground">
            {project.name}
          </span>
          <StartEllipsisText
            value={project.projectDir}
            className="flex-1 text-xs text-muted-foreground/70"
          />
        </span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
          {projectSummary(project, now)}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-2.5">
        {project.agents.map(({ agent }) => (
          <AgentTypeIcon key={agent} agentTypeName={agent} size={18} whiteForOpenAI />
        ))}
      </span>
    </label>
  );
}

export function ImportProjectList({
  projects,
  selected,
  onChange,
  picker,
}: {
  projects: ImportableProject[];
  selected: ReadonlySet<string>;
  onChange: (next: ReadonlySet<string>) => void;
  picker?: ReactNode;
}) {
  const [now] = useState(() => Date.now());
  const [showOlder, setShowOlder] = useState(false);
  const { recent, older } = splitByAge(projects, now);
  const first = recent.length > 0 ? recent : older;
  const folded = recent.length > 0 ? older : [];
  const shown = showOlder ? [...first, ...folded] : first;

  const row = (project: ImportableProject) => (
    <ProjectRow
      key={project.id}
      project={project}
      now={now}
      checked={selected.has(project.id)}
      onToggle={() => onChange(toggled(selected, project.id))}
    />
  );
  const scrollOlderRowsIntoView = (event: TransitionEvent<HTMLDivElement>) => {
    if (!showOlder || event.propertyName !== 'grid-template-rows') return;
    event.currentTarget.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  const countLabel = (count: number) => (count === 1 ? 'project' : 'projects');

  return (
    <ListFrame
      label={
        picker ??
        (recent.length > 0 ? 'Last 30 days' : `${older.length} ${countLabel(older.length)}`)
      }
      ids={projects.map((project) => project.id)}
      shownIds={shown.map((project) => project.id)}
      selected={selected}
      onChange={onChange}
    >
      <div className="divide-y divide-border/50">
        {first.map(row)}
        {folded.length > 0 && (
          <button
            type="button"
            aria-expanded={showOlder}
            onClick={() => setShowOlder((open) => !open)}
            className={cn(ROW, 'w-full py-2.5 text-left text-xs text-muted-foreground')}
          >
            <ChevronDown
              className={cn('size-4 shrink-0 transition-transform', showOlder && 'rotate-180')}
            />
            {folded.length} older {countLabel(folded.length)}
          </button>
        )}
      </div>
      <div onTransitionEnd={scrollOlderRowsIntoView}>
        <Collapse open={showOlder}>
          <div className="divide-y divide-border/50 border-t border-border/50">
            {folded.map(row)}
          </div>
        </Collapse>
      </div>
    </ListFrame>
  );
}

export function sessionKey(session: ImportableSession): string {
  return `${session.machineId}:${session.agent}:${session.nativeId}`;
}

export function ImportSessionList({
  sessions,
  selected,
  onChange,
  picker,
  typing,
  machineName,
}: {
  sessions: ImportableSession[];
  selected: ReadonlySet<string>;
  onChange: (next: ReadonlySet<string>) => void;
  picker?: ReactNode;
  typing: boolean;
  /** Null when every session is on one machine. */
  machineName: ((machineId: string) => string) | null;
}) {
  const [now] = useState(() => Date.now());
  return (
    <ListFrame
      label={picker ?? sessionsLabel(sessions.length)}
      ids={sessions.map(sessionKey)}
      typing={typing}
      selected={selected}
      onChange={onChange}
    >
      {sessions.length === 0 && (
        <p className="px-4 py-6 text-center text-xs text-muted-foreground">No sessions match</p>
      )}
      <div className="divide-y divide-border/50">
        {sessions.map((session) => {
          const key = sessionKey(session);
          return (
            <label
              key={key}
              data-flip={key}
              className={cn(ROW, 'py-2.5 [contain-intrinsic-size:auto_40px] [content-visibility:auto]')}
            >
              <Checkbox
                checked={selected.has(key)}
                onChange={() => onChange(toggled(selected, key))}
              />
              <AgentTypeIcon agentTypeName={session.agent} size={16} whiteForOpenAI />
              <span className="min-w-0 flex-1 truncate text-[13px] text-foreground" title={session.title}>
                {session.title}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {[machineName?.(session.machineId), session.app, agoLabel(session.updatedAt, now)]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </label>
          );
        })}
      </div>
    </ListFrame>
  );
}

export function ImportButton({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <Button
      data-dialog-confirm
      disabled={count === 0}
      onClick={onClick}
      className="min-w-[140px]"
    >
      {count === 0 ? (
        'Import'
      ) : (
        <span>
          Import <RollingNumber value={count} /> {count === 1 ? 'session' : 'sessions'}
        </span>
      )}
    </Button>
  );
}
