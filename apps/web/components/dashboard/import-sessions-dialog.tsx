'use client';


import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Search } from 'lucide-react';

import { AgentPicker } from '@/components/dashboard/agent-picker';
import {
  ImportButton,
  ImportProjectList,
  ImportSessionList,
  sessionKey,
} from '@/components/dashboard/import-lists';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { TextSwap } from '@/components/ui/swap';
import type { MachineSummary } from '@/lib/backend-api';
import { useProjectPick } from '@/lib/hooks/use-project-pick';
import { machineDisplayName } from '@/lib/machine-display';
import {
  ALL_AGENTS,
  isPicked,
  listImportableProjects,
  listImportableSessions,
  matchesSearch,
  projectsOfAgents,
  sessionsLabel,
  type ImportableProject,
  type ImportableSession,
} from '@/lib/session-import';
import { startImport } from '@/lib/session-import-queue';

type Load<Row> = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; rows: Row[] };

function useRows<Row>(read: () => Promise<Row[]>): { load: Load<Row>; retry: () => void } {
  const [load, setLoad] = useState<Load<Row>>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  // Read once per attempt: the caller's machine list is a new array every 30 s.
  const [readOnce] = useState(() => read);
  useEffect(() => {
    let stale = false;
    setLoad({ state: 'loading' });
    readOnce().then(
      (rows) => {
        if (!stale) setLoad({ state: 'ready', rows });
      },
      () => {
        if (!stale) setLoad({ state: 'failed' });
      },
    );
    return () => {
      stale = true;
    };
  }, [readOnce, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { load, retry };
}

function LoadingRows() {
  return (
    <div className="divide-y divide-border/50 rounded-xl border border-border/60 bg-foreground/[0.03]">
      {[40, 56, 48].map((width) => (
        <div key={width} className="flex items-center gap-3 px-4 py-3">
          <div className="size-4 shrink-0 animate-pulse rounded bg-foreground/10" />
          <div className="h-3 animate-pulse rounded bg-foreground/10" style={{ width: `${width}%` }} />
        </div>
      ))}
    </div>
  );
}

function ImportDialog<Row>({
  description,
  empty,
  load,
  onRetry,
  onClose,
  children,
}: {
  /** Called with [] until the rows are in. */
  description: (rows: Row[]) => string;
  empty: string;
  load: Load<Row>;
  onRetry: () => void;
  onClose: () => void;
  children: (rows: Row[]) => ReactNode;
}) {
  const hasRows = load.state === 'ready' && load.rows.length > 0;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} focusField={false}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Import sessions</DialogTitle>
          <DialogDescription>
            <TextSwap>{description(load.state === 'ready' ? load.rows : [])}</TextSwap>
          </DialogDescription>
        </DialogHeader>
        {hasRows ? (
          <div className="motion-fade-in flex min-h-0 flex-col gap-4">{children(load.rows)}</div>
        ) : (
          <>
            {load.state === 'loading' ? (
              <LoadingRows />
            ) : (
              <p className="motion-fade-in py-4 text-center text-sm text-muted-foreground">
                {load.state === 'failed' ? "Couldn't list the sessions" : empty}
              </p>
            )}
            <DialogFooter>
              <Button variant="ghost" onClick={onClose}>
                {load.state === 'ready' ? 'Close' : 'Cancel'}
              </Button>
              {load.state === 'failed' && (
                <Button data-dialog-confirm variant="outline" onClick={onRetry}>
                  Try again
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PickFooter({
  count,
  onCancel,
  onImport,
}: {
  count: number;
  onCancel: () => void;
  onImport: () => void;
}) {
  return (
    <DialogFooter>
      <Button variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
      <ImportButton count={count} onClick={onImport} />
    </DialogFooter>
  );
}

function distinctAgents(rows: { agent: string }[]): string[] {
  return [...new Set(rows.map((row) => row.agent))].sort();
}

function useAgentPick(agents: string[]) {
  const [pick, setPick] = useState(ALL_AGENTS);
  const picker =
    agents.length > 1 ? <AgentPicker agents={agents} pick={pick} onChange={setPick} /> : undefined;
  return { pick, picker };
}

async function sessionsOnMachines(
  machines: MachineSummary[],
  projectId: string,
): Promise<ImportableSession[]> {
  const answers = await Promise.allSettled(
    machines.map((machine) => listImportableSessions(machine.machine_id, projectId)),
  );
  const listed = answers.filter((answer) => answer.status === 'fulfilled');
  if (listed.length === 0) throw new Error('no machine answered');
  return listed.flatMap((answer) => answer.value).sort((a, b) => b.updatedAt - a.updatedAt);
}

function SessionPicker({
  sessions,
  machines,
  onClose,
}: {
  sessions: ImportableSession[];
  machines: MachineSummary[];
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState('');
  const { pick, picker } = useAgentPick(distinctAgents(sessions));
  const search = query.trim();
  const shown = sessions.filter(
    (session) => isPicked(pick, session.agent) && matchesSearch(session, search),
  );
  // Also the ticked ones a filter hides: ticking and searching on add up.
  const picked = sessions.filter((session) => selected.has(sessionKey(session)));
  const spansMachines = new Set(sessions.map((session) => session.machineId)).size > 1;
  const nameOf = (machineId: string) =>
    machineDisplayName(machines.find((m) => m.machine_id === machineId) ?? { machine_id: machineId });
  return (
    <>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search sessions"
          aria-label="Search sessions"
          className="pl-9"
        />
      </div>
      <ImportSessionList
        sessions={shown}
        selected={selected}
        onChange={setSelected}
        picker={picker}
        typing={search !== ''}
        machineName={spansMachines ? nameOf : null}
      />
      <PickFooter
        count={picked.length}
        onCancel={onClose}
        onImport={() => {
          startImport(picked, 'project_menu');
          onClose();
        }}
      />
    </>
  );
}

export function ImportProjectSessionsDialog({
  project,
  machines,
  onClose,
}: {
  project: { id: string; name: string };
  machines: MachineSummary[];
  onClose: () => void;
}) {
  const { load, retry } = useRows(() => sessionsOnMachines(machines, project.id));
  return (
    <ImportDialog
      description={(sessions) =>
        // With one agent the count is above the list, where the picker would be.
        distinctAgents(sessions).length > 1
          ? `${sessionsLabel(sessions.length)} in ${project.name} aren't in Vicoa yet.`
          : `Sessions in ${project.name} that aren't in Vicoa yet.`
      }
      empty={`Every session in ${project.name} is already in Vicoa.`}
      load={load}
      onRetry={retry}
      onClose={onClose}
    >
      {(sessions) => <SessionPicker sessions={sessions} machines={machines} onClose={onClose} />}
    </ImportDialog>
  );
}

function ProjectPicker({ projects, onClose }: { projects: ImportableProject[]; onClose: () => void }) {
  const { pick, picker } = useAgentPick(distinctAgents(projects.flatMap(({ agents }) => agents)));
  const shown = projectsOfAgents(projects, pick);
  const { selected, setSelected, items } = useProjectPick(shown);
  return (
    <>
      <ImportProjectList
        projects={shown}
        selected={selected}
        onChange={setSelected}
        picker={picker}
      />
      <PickFooter
        count={items.length}
        onCancel={onClose}
        onImport={() => {
          startImport(items, 'machines');
          onClose();
        }}
      />
    </>
  );
}

export function ImportMachineSessionsDialog({
  machine,
  onClose,
}: {
  machine: MachineSummary;
  onClose: () => void;
}) {
  const { load, retry } = useRows(() => listImportableProjects(machine.machine_id));
  const name = machineDisplayName(machine);
  return (
    <ImportDialog
      description={() => `Sessions on ${name} that aren't in Vicoa yet.`}
      empty={`Every session on ${name} is already in Vicoa.`}
      load={load}
      onRetry={retry}
      onClose={onClose}
    >
      {(projects) => <ProjectPicker projects={projects} onClose={onClose} />}
    </ImportDialog>
  );
}
