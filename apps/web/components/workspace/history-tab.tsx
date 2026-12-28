'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ListFilter, Loader2, Search } from 'lucide-react';
import { agentLabelOf } from '@/components/dashboard/agent-picker';
import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { LoadError } from '@/components/dashboard/load-error';
import { getSessionTitle } from '@/components/dashboard/session-display';
import { CLOSED_STATUSES } from '@/components/dashboard/session-grouping';
import { projectLabel } from '@/components/dashboard/task-ui';
import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import { PANEL_BG } from '@/components/files-git-panel/styles';
import { Button } from '@/components/ui/button';
import { Collapse, CollapseOf } from '@/components/ui/collapse';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { FlipList } from '@/components/ui/flip-list';
import { StateIcon } from '@/components/ui/icon-swap';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import type { AgentInstanceResponse, AgentProfile, ProjectResponse } from '@/lib/backend-api';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { useRevealClass } from '@/lib/hooks/use-reveal-class';
import { useNow } from '@/lib/hooks/use-session-liveness';
import { useSessionHistory } from '@/lib/hooks/use-session-history';
import { recordLoadFailure } from '@/lib/load-failure';
import {
  groupByDay,
  shortAge,
  type HistoryRow,
  type HistoryShow,
  type ServerNamesByAgentId,
} from '@/lib/session-history';
import { startImport } from '@/lib/session-import-queue';
import { agentPrincipal, useAgentProfiles } from '@/lib/use-agent-profiles';
import { useProjects } from '@/lib/use-projects';
import { cn } from '@/lib/utils';
import {
  historyScrollTop,
  keepHistoryScrollTop,
  useHistoryView,
  type HistoryView,
} from '@/lib/workspace/history-view';
import { ProjectScopeMenu } from './project-scope-menu';
import { SessionMarks } from './session-marks';
import { ToolRow, useOpenFromTool } from './tab-bodies';
import type { TabBodyProps } from './tab-kinds';
import { useSessionLabel } from './use-session-label';
import { useWorkspace } from './workspace-context';

const SEARCH_DELAY_MS = 200;
const CLOCK_MS = 60_000;
/** Room for one import or one new session; a bigger change is another list. */
const MOST_GLIDING = 3;
const MAX_TAB_TITLE = 200;

const SHOW_OPTIONS: { value: HistoryShow; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'archived', label: 'Archived' },
  { value: 'not-imported', label: 'Not imported' },
];

export function HistoryTabBody({ tab }: TabBodyProps) {
  const ws = useWorkspace();
  const openFromTool = useOpenFromTool();
  const [view, updateView] = useHistoryView(tab.id, ws.projectId);
  const { pickedProject, show, agent, search } = view;
  const projectId =
    pickedProject && pickedProject.workspaceProjectId === ws.projectId ? pickedProject.projectId : ws.projectId;
  const projects = useProjects().projects ?? [];
  const project = projectId ? (projects.find((p) => p.id === projectId) ?? null) : null;
  const pickableProjects = projects.filter((p) => !p.is_archived || p.id === projectId);

  const codingAgent = agent && 'id' in agent ? agent : null;
  const agentProfileId = agent && 'profileId' in agent ? agent.profileId : null;
  const filter = { projectId, show, agent: codingAgent?.id ?? null, agentProfileId, search };
  const { rows, agents, isLoading, firstPageError, retry, hasMore, loadMore } = useSessionHistory(
    filter,
    codingAgent?.serverNames ?? [],
  );
  const revealClass = useRevealClass(isLoading);

  const open = useCallback(
    (row: HistoryRow) => {
      if (row.instanceId !== null) {
        openFromTool({ kind: 'session', instanceId: row.instanceId }, { preview: true });
      } else if (row.local) {
        const { machineId, agent: localAgent, nativeId, projectDir } = row.local;
        const title = row.title.slice(0, MAX_TAB_TITLE);
        openFromTool(
          { kind: 'local-session', machineId, agent: localAgent, nativeId, title, ...(projectDir ? { projectDir } : {}) },
          { preview: true },
        );
      }
    },
    [openFromTool],
  );

  const filtered = show !== 'all' || agent !== null || search !== '';
  return (
    <div className="flex h-full min-h-0 flex-col" style={{ backgroundColor: PANEL_BG }}>
      <ToolRow>
        <ProjectScopeMenu
          projects={pickableProjects}
          project={project}
          onSelect={(id) => updateView({ pickedProject: { workspaceProjectId: ws.projectId, projectId: id } })}
        />
        <SearchBox search={search} onSearch={(next) => updateView({ search: next })} />
        <FilterMenu view={view} agents={agents} onChange={updateView} />
      </ToolRow>
      {firstPageError !== undefined ? (
        <LoadError
          title="Couldn't load your sessions"
          failure={recordLoadFailure(null, { error: firstPageError, startedAt: 0, failedAt: 0 })}
          onRetry={retry}
        />
      ) : isLoading ? (
        <div className="flex flex-1 items-center justify-center">
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 font-mono text-sm text-muted-foreground">
          {filtered ? 'No sessions match' : project ? 'No sessions in this project' : 'No sessions yet'}
          {filtered && (
            <Button
              variant="outline"
              size="sm"
              className="cursor-pointer text-xs"
              onClick={() => updateView({ show: 'all', agent: null, search: '' })}
            >
              Clear filters
            </Button>
          )}
        </div>
      ) : (
        <SessionList
          key={tab.id}
          tabId={tab.id}
          rows={rows}
          projects={projectId === null ? projects : null}
          searching={search !== ''}
          hasMore={hasMore}
          onLoadMore={loadMore}
          onOpen={open}
          className={revealClass}
        />
      )}
    </div>
  );
}

function SearchBox({ search, onSearch }: { search: string; onSearch: (search: string) => void }) {
  const [typed, setTyped] = useState(search);
  const [sent, setSent] = useState(search);
  const changedOutside = search !== sent;
  if (changedOutside) {
    setSent(search);
    setTyped(search);
  }
  const onSearchRef = useRef(onSearch);
  onSearchRef.current = onSearch;
  const wanted = typed.trim();
  useEffect(() => {
    if (wanted === sent) return;
    const timer = setTimeout(() => {
      setSent(wanted);
      onSearchRef.current(wanted);
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [wanted, sent]);
  return (
    <div className="relative min-w-0 flex-1">
      <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <input
        type="text"
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        placeholder="Search history"
        aria-label="Search history"
        className="h-7 w-full rounded-md bg-foreground/[0.05] pl-7 pr-2 text-xs text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
      />
    </div>
  );
}

const MENU_LABEL = 'text-[0.8rem] font-normal text-muted-foreground';

function MenuOption({
  icon,
  label,
  checked,
  onSelect,
}: {
  icon?: React.ReactNode;
  label: string;
  checked: boolean;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem className="cursor-pointer text-xs" onSelect={onSelect}>
      {icon}
      <span className="min-w-0 truncate">{label}</span>
      {checked && <Check className="ml-auto h-3 w-3 shrink-0" />}
    </DropdownMenuItem>
  );
}

function FilterMenu({
  view,
  agents,
  onChange,
}: {
  view: HistoryView;
  agents: ServerNamesByAgentId;
  onChange: (patch: Partial<HistoryView>) => void;
}) {
  const active = view.show !== 'all' || view.agent !== null;
  const { profiles, byId } = useAgentProfiles();
  const pickedId = view.agent && 'profileId' in view.agent ? view.agent.profileId : null;
  const picked = pickedId === null ? null : (byId.get(pickedId) ?? null);
  // Only a coding agent's own sessions can be outside Vicoa.
  const shows = pickedId === null ? SHOW_OPTIONS : SHOW_OPTIONS.filter(({ value }) => value !== 'not-imported');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title="Filter"
          aria-label="Filter"
          className={cn(
            'inline-flex h-7 min-w-7 shrink-0 cursor-pointer items-center justify-center rounded px-1.5 transition-colors hover:bg-muted hover:text-foreground',
            active ? 'bg-foreground/[0.08] text-foreground' : 'text-muted-foreground',
          )}
        >
          <ListFilter className="size-3.5 shrink-0" />
          <CollapseOf value={picked} axis="x">
            {(profile) => <PrincipalAvatar principal={agentPrincipal(profile)} size="xs" className="ml-1.5" />}
          </CollapseOf>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="custom-scrollbar w-44 text-xs">
        <DropdownMenuLabel className={MENU_LABEL}>Show</DropdownMenuLabel>
        {shows.map(({ value, label }) => (
          <MenuOption key={value} label={label} checked={view.show === value} onSelect={() => onChange({ show: value })} />
        ))}
        {(agents.size + profiles.length > 1 || view.agent !== null) && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className={MENU_LABEL}>Agent</DropdownMenuLabel>
            <MenuOption label="All agents" checked={view.agent === null} onSelect={() => onChange({ agent: null })} />
            {profiles.map((profile) => (
              <MenuOption
                key={profile.id}
                icon={<PrincipalAvatar principal={agentPrincipal(profile)} size="xs" className="-mx-px" />}
                label={profile.name}
                checked={pickedId === profile.id}
                onSelect={() =>
                  onChange({
                    agent: { profileId: profile.id },
                    show: view.show === 'not-imported' ? 'all' : view.show,
                  })
                }
              />
            ))}
            {[...agents].map(([id, serverNames]) => (
              <MenuOption
                key={id}
                icon={<AgentTypeIcon agentTypeName={id} size={14} whiteForOpenAI />}
                label={agentLabelOf(id)}
                checked={view.agent !== null && 'id' in view.agent && view.agent.id === id}
                onSelect={() => onChange({ agent: { id, serverNames } })}
              />
            ))}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SessionList({
  tabId,
  rows,
  projects,
  searching,
  hasMore,
  onLoadMore,
  onOpen,
  className,
}: {
  tabId: string;
  rows: HistoryRow[];
  projects: ProjectResponse[] | null;
  searching: boolean;
  hasMore: boolean;
  onLoadMore: () => void;
  onOpen: (row: HistoryRow) => void;
  className?: string;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const now = useNow(CLOCK_MS);
  const { recentInstances } = useAgentDashboard();
  const listed = useMemo(() => new Map(recentInstances.map((row) => [row.id, row])), [recentInstances]);
  const { byId: profiles } = useAgentProfiles();
  const projectNames = useMemo(
    () => new Map((projects ?? []).map((project) => [project.id, projectLabel(project)])),
    [projects],
  );

  useLayoutEffect(() => {
    if (scrollerRef.current) scrollerRef.current.scrollTop = historyScrollTop(tabId);
  }, [tabId]);

  const onLoadMoreRef = useRef(onLoadMore);
  onLoadMoreRef.current = onLoadMore;
  useEffect(() => {
    if (!hasMore || !endRef.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) onLoadMoreRef.current();
      },
      { root: scrollerRef.current, rootMargin: '0px 0px 600px 0px' },
    );
    observer.observe(endRef.current);
    return () => observer.disconnect();
    // IntersectionObserver reports only changes: an end still in view after a page needs a new one.
  }, [hasMore, rows.length]);

  return (
    <div
      ref={scrollerRef}
      onScroll={(event) => keepHistoryScrollTop(tabId, event.currentTarget.scrollTop)}
      className={cn('custom-scrollbar min-h-0 flex-1 overflow-y-auto px-2 pb-6 pt-1', className)}
    >
      <FlipList
        listRef={listRef}
        order={rows.map((row) => row.key).join()}
        most={MOST_GLIDING}
        when={() => !searching}
      >
        <div ref={listRef}>
          {groupByDay(rows, now).map((day) => (
            <section key={day.label}>
              <h3
                data-flip={`day:${day.label}`}
                className="px-2 pb-1 pt-4 text-[0.8rem] font-normal text-muted-foreground"
              >
                {day.label}
              </h3>
              {day.rows.map((row) => (
                <SessionRow
                  key={row.key}
                  row={row}
                  now={now}
                  liveRow={row.instanceId === null ? undefined : listed.get(row.instanceId)}
                  profile={row.agentProfileId === null ? undefined : profiles.get(row.agentProfileId)}
                  projectName={projects && (projectNames.get(row.projectId ?? '') ?? row.fallbackProjectName)}
                  onOpen={onOpen}
                />
              ))}
            </section>
          ))}
        </div>
      </FlipList>
      {hasMore && (
        <div ref={endRef} className="flex justify-center py-3">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
        </div>
      )}
    </div>
  );
}

function SessionRow({
  row,
  now,
  liveRow,
  profile,
  projectName,
  onOpen,
}: {
  row: HistoryRow;
  now: number;
  liveRow: AgentInstanceResponse | undefined;
  profile: AgentProfile | undefined;
  projectName: string | null;
  onOpen: (row: HistoryRow) => void;
}) {
  const title = liveRow ? getSessionTitle(liveRow) : row.title;
  return (
    <div
      data-flip={row.key}
      onClick={() => onOpen(row)}
      className="flex h-9 cursor-pointer items-center gap-2.5 rounded-md px-2 transition-colors [contain-intrinsic-size:auto_36px] [content-visibility:auto] focus-within:bg-foreground/[0.06] hover:bg-foreground/[0.06]"
    >
      {profile ? (
        <PrincipalAvatar principal={agentPrincipal(profile)} size="xs" />
      ) : (
        <AgentTypeIcon agentTypeName={row.agentName} size={14} whiteForOpenAI />
      )}
      {/* Its click bubbles to the row's. */}
      <button
        type="button"
        title={title}
        className="min-w-0 flex-1 cursor-pointer truncate text-left text-[13px] text-foreground outline-none"
      >
        {title}
      </button>
      {liveRow && !CLOSED_STATUSES.has(liveRow.status) && <LiveMarks instanceId={liveRow.id} />}
      {projectName && <span className="max-w-28 shrink-0 truncate text-xs text-muted-foreground">{projectName}</span>}
      <ImportButton row={row} />
      <span className="min-w-6 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
        {shortAge(row.activeAt, now)}
      </span>
    </div>
  );
}

function LiveMarks({ instanceId }: { instanceId: string }) {
  const { working, unread } = useSessionLabel(instanceId);
  return <SessionMarks working={working} unread={unread} />;
}

function ImportButton({ row }: { row: HistoryRow }) {
  const { local, instanceId } = row;
  const importing = row.importing || instanceId !== null;
  return (
    <Collapse open={local !== null && instanceId === null} axis="x" className="shrink-0">
      <Button
        variant="outline"
        size="sm"
        aria-label={importing ? 'Importing' : 'Import'}
        disabled={importing}
        className="h-6 w-14 cursor-pointer px-0 text-xs"
        onClick={(event) => {
          event.stopPropagation();
          if (local) startImport([local], 'history');
        }}
      >
        <StateIcon state={importing ? 'importing' : 'idle'}>{importing ? <WorkingSpinner size={13} /> : 'Import'}</StateIcon>
      </Button>
    </Collapse>
  );
}
