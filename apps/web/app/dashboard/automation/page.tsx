'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Check, Folders, ListFilter, Plus, Repeat } from 'lucide-react';
import { AutomationIcon } from '@/components/dashboard/automation-icon';
import { LoadError } from '@/components/dashboard/load-error';
import { Button } from '@/components/ui/button';
import { useRetryingLoad } from '@/lib/hooks/use-retrying-load';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useRevealClass } from '@/lib/hooks/use-reveal-class';
import { NO_PROJECT_LABEL, ProjectIcon, projectLabel } from '@/components/dashboard/task-ui';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { isMachineOnline, sortMachinesOnlineFirst } from '@/lib/session-liveness';
import { resumeSession } from '@/lib/session-resume';
import { getWsClient, RpcError } from '@/lib/ws-client';
import {
  AGENT_CATALOG_FALLBACK,
  toSpawnMetadata,
  type AgentCatalog,
  type SessionConfig,
} from '@/lib/agent-catalog';
import { onAutomationsPaused } from '@/lib/agent-delete';
import { useAgentProfiles } from '@/lib/use-agent-profiles';
import { useProjects } from '@/lib/use-projects';
import { machineDisplayName } from '@/lib/machine-display';
import { toast } from '@/lib/toast';
import { resolveWorktreeSpawn } from '@/lib/worktree-selection';
import {
  refusalReason,
  type AutomationResponse,
  type MachineSummary,
  type ProjectResponse,
} from '@/lib/backend-api';
import { DRAG_REGION, NO_DRAG } from '@/lib/app-region';
import { PageHeaderLead } from '@/components/dashboard/page-header-lead';
import { AutomationList, type AutomationFilter } from './components/automation-list';
import { AutomationListSkeleton } from './components/automation-skeleton';
import { AutomationEmptyState } from './components/empty-state';
import {
  getAutomationCache,
  readStoredAutomations,
  setAutomationCache,
} from './lib/automation-cache';
import { DetailPanel } from './components/detail-panel';
import { SortMenu } from './components/sort-menu';
import { SharedDetailPanel } from './components/shared-detail-panel';
import type { AutomationTemplate } from './lib/templates';
import { NO_PROJECT } from './lib/group-by-project';
import {
  activeProjectFilter,
  matchesProjectFilter,
  newAutomationFolder,
} from './lib/project-filter';
import { reorderRows } from './lib/order';
import {
  recurringOptions,
  SCHEDULE_FILTER_LABELS,
  type RecurringOption,
  type ScheduleFilter,
} from './lib/schedule-filter';
import {
  DEFAULT_SORT,
  DEFAULT_SORT_DIRECTION,
  parseSort,
  SORT_STORAGE_KEY,
  type AutomationSort,
} from './lib/sort';

type Selection = AutomationResponse | 'new' | null;

/** Someone else's automation, reaching the viewer through a shared project. */
function isShared(a: AutomationResponse): boolean {
  return a.owner != null;
}

/** Replace a row in place, or put a new one on top. */
function upsert(rows: AutomationResponse[], row: AutomationResponse): AutomationResponse[] {
  return rows.some((a) => a.id === row.id)
    ? rows.map((a) => (a.id === row.id ? row : a))
    : [row, ...rows];
}

/** Projects whose automations the viewer may list: their own, team-owned, or
 *  shared with a grant that covers automations. */
function canListAutomations(p: ProjectResponse): boolean {
  return !p.is_archived && !p.is_inbox && (p.scopes ?? []).includes('automations');
}

// Machine liveness (the "Runs on" online dot) is derived from `last_heartbeat_at`
// vs. the wall clock, so a one-shot fetch goes stale and flips a live machine to
// "offline" after the ~90s threshold. Re-poll the list on this cadence to keep
// the heartbeat fresh. Matches the new-session page.
const MACHINE_REFRESH_INTERVAL_MS = 30_000;

// The project picker's rows, as on the Tasks page: a tick keeps the menu open.
const keepMenuOpen = (event: Event) => event.preventDefault();
const PROJECT_ITEM_CLASS = 'cursor-pointer text-xs';

const FILTER_LABELS: Record<AutomationFilter, string> = {
  all: 'All',
  active: 'Active',
  paused: 'Paused',
  completed: 'Completed',
};

// useSearchParams needs a Suspense boundary for prerender (same pattern as
// sessions/new/page.tsx).
export default function AutomationPage() {
  return (
    <Suspense fallback={null}>
      <AutomationPageInner />
    </Suspense>
  );
}

function AutomationPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { api } = useAgentDashboard();
  const { profiles: agentProfiles } = useAgentProfiles();

  // Seed from the in-memory cache (lib/automation-cache.ts) so revisiting the
  // tab paints the last-loaded list instantly; a cold visit starts empty +
  // loading and shows the skeleton until the copy on disk or the server
  // answers. Every case revalidates on mount.
  const [automations, setAutomations] = useState<AutomationResponse[]>(
    () => getAutomationCache()?.automations ?? [],
  );
  const [machines, setMachines] = useState<MachineSummary[]>(
    () => getAutomationCache()?.machines ?? [],
  );
  // `automations` is everything you can see: all of yours, plus your
  // collaborators' (read-only) in projects shared with you. The project
  // picker narrows it to any set of projects, NO_PROJECT standing for yours
  // filed nowhere; an empty set is every project, grouped by project.
  // Archived projects are left out.
  const { projects: allProjects } = useProjects();
  const projects = useMemo(
    () => (allProjects ?? []).filter((p) => !p.is_archived),
    [allProjects],
  );
  const pickableProjects = useMemo(() => projects.filter(canListAutomations), [projects]);
  // What was ticked, and the same narrowed to what the picker still lists
  // (left as ticked until the project list has loaded).
  const [projectPicks, setProjectPicks] = useState<ReadonlySet<string>>(() => new Set());
  const projectFilter = useMemo(
    () => activeProjectFilter(projectPicks, allProjects ? pickableProjects : null),
    [projectPicks, allProjects, pickableProjects],
  );
  const [catalog, setCatalog] = useState<AgentCatalog>(
    () => getAutomationCache()?.catalog ?? AGENT_CATALOG_FALLBACK,
  );
  const [isLoading, setIsLoading] = useState(() => getAutomationCache() === null);
  const revealClass = useRevealClass(isLoading);
  const fromServerRef = useRef(getAutomationCache() !== null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const [historyKey, setHistoryKey] = useState(0);
  const [filter, setFilter] = useState<AutomationFilter>('all');
  const [scheduleFilter, setScheduleFilter] = useState<ScheduleFilter>('all');
  // Null until the viewer picks an ordering, which is kept across visits, per
  // browser. Until then the list is in their drag order, the same as Manual.
  const [sort, setSort] = useState<AutomationSort | null>(null);
  const { sortBy, sortDirection } = sort ?? {
    sortBy: DEFAULT_SORT,
    sortDirection: DEFAULT_SORT_DIRECTION,
  };
  useEffect(() => {
    const saved = parseSort(window.localStorage.getItem(SORT_STORAGE_KEY));
    if (saved) setSort(saved);
  }, []);
  const updateSort = useCallback((patch: Partial<AutomationSort>) => {
    setSort((prev) => {
      const next = {
        sortBy: DEFAULT_SORT,
        sortDirection: DEFAULT_SORT_DIRECTION,
        ...prev,
        ...patch,
      };
      try {
        window.localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);
  const [deleteTarget, setDeleteTarget] = useState<AutomationResponse | null>(null);
  // Template to seed create mode; null = start from scratch.
  const [newTemplate, setNewTemplate] = useState<AutomationTemplate | null>(null);

  const openCreate = useCallback((template: AutomationTemplate | null = null) => {
    setNewTemplate(template);
    setSelection('new');
  }, []);

  // The drag-order save in flight, if any: a refetch waits for it, or it could
  // land before the save and snap the list back to the old order.
  const orderSaveRef = useRef<Promise<unknown> | null>(null);

  const refresh = useCallback(async () => {
    if (!api) return;
    await orderSaveRef.current;
    const [automationList, machineList] = await Promise.all([
      api.listAutomations({ scope: 'all' }),
      api.listMachines(),
    ]);
    fromServerRef.current = true;
    setAutomations(automationList);
    setMachines(sortMachinesOnlineFirst(machineList));
    setIsLoading(false);
    return automationList;
  }, [api]);

  // Keep only the machine list warm so the "Runs on" online dot stays accurate
  // (heartbeats decay against the wall clock). Silent: failures keep the
  // last-known machines rather than surfacing an error over good data.
  const silentRefreshMachines = useCallback(async () => {
    if (!api) return;
    try {
      const machineList = await api.listMachines();
      setMachines(sortMachinesOnlineFirst(machineList));
    } catch {
      /* ignore */
    }
  }, [api]);

  useEffect(() => {
    if (fromServerRef.current) return;
    let cancelled = false;
    void readStoredAutomations().then((stored) => {
      if (cancelled || !stored || fromServerRef.current) return;
      setAutomations(stored.automations);
      setMachines(stored.machines);
      setCatalog(stored.catalog);
      setIsLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const load = useCallback(async () => {
    await refresh();
    api
      ?.getAgentCatalog()
      .then(setCatalog)
      .catch(() => {
        /* the cached or baked-in catalog is already in state */
      });
  }, [api, refresh]);
  const { failure: loadFailure, retry: retryLoad } = useRetryingLoad(load);

  useEffect(
    () =>
      onAutomationsPaused(() => {
        refresh()
          .then((list) =>
            setSelection((sel) =>
              sel && sel !== 'new' ? list?.find((a) => a.id === sel.id) ?? sel : sel,
            ),
          )
          .catch((err) => console.error('Failed to reload automations:', err));
      }),
    [refresh],
  );

  // Poll the machine list so liveness stays fresh while the tab is open.
  useEffect(() => {
    if (!api) return;
    const id = setInterval(silentRefreshMachines, MACHINE_REFRESH_INTERVAL_MS);
    return () => clearInterval(id);
  }, [api, silentRefreshMachines]);

  // Deep link from the ⌘K palette: /dashboard/automation?automation={id}
  // opens that automation's detail panel once its row is available (cached
  // rows immediately, else after the fetch lands), then strips the param so
  // refresh/back doesn't reopen it. An unknown id leaves the list as-is.
  useEffect(() => {
    const automationId = searchParams?.get('automation');
    if (!automationId) return;
    if (automationId === 'new') {
      // The task→automation "Repeat…" deep link is handled by its own effect
      // below, which needs an async task fetch; skip the blank-create here.
      if (searchParams?.get('taskId')) return;
      openCreate();
      router.replace('/dashboard/automation', { scroll: false });
      return;
    }
    const target = automations.find((a) => a.id === automationId);
    if (target) {
      setSelection(target);
      router.replace('/dashboard/automation', { scroll: false });
      return;
    }
    // Not in the loaded list (cached rows from before it existed, say):
    // fetch it rather than ignore the link.
    if (!api || isLoading) return;
    router.replace('/dashboard/automation', { scroll: false });
    api
      .getAutomation(automationId)
      .then(setSelection)
      .catch(() => {});
  }, [api, isLoading, searchParams, automations, router, openCreate]);

  // `?project={id}` opens the list on one project (the sidebar's project
  // menu links here), then strips the param like the deep link above.
  useEffect(() => {
    const projectId = searchParams?.get('project');
    if (!projectId) return;
    setProjectPicks(new Set([projectId]));
    router.replace('/dashboard/automation', { scroll: false });
  }, [searchParams, router]);

  // "Repeat…" from a task: /dashboard/automation?automation=new&taskId={id}.
  // Fetch the task, seed the create form's title + prompt from it, and resolve
  // the machine/directory from the task's linked project (preferring an online
  // machine). Waits for the server's machine list so directory resolution can
  // pick a live one; consumed once so the stripped URL / re-render can't reopen
  // it.
  const consumedTaskRef = useRef<string | null>(null);
  useEffect(() => {
    if (!api || !fromServerRef.current || machines.length === 0) return;
    if (searchParams?.get('automation') !== 'new') return;
    const taskId = searchParams?.get('taskId');
    if (!taskId || consumedTaskRef.current === taskId) return;
    consumedTaskRef.current = taskId;

    (async () => {
      try {
        const [task, projects] = await Promise.all([
          api.getTask(taskId),
          api.listProjects(),
        ]);
        const links = projects.find((p) => p.id === task.project_id)?.directories ?? [];
        const link =
          links.find((d) =>
            machines.some((m) => m.machine_id === d.machine_id && isMachineOnline(m)),
          ) ?? links[0];
        const prompt = [task.title, task.description?.trim()].filter(Boolean).join('\n\n');
        openCreate({
          id: `task-${task.id}`,
          icon: Repeat,
          title: task.title,
          description: task.description ?? '',
          prompt,
          machineId: link?.machine_id ?? undefined,
          directory: link?.local_path ?? undefined,
        });
      } catch {
        // The task fetch failed — still open a blank create so the click isn't
        // a dead end.
        openCreate();
      } finally {
        router.replace('/dashboard/automation', { scroll: false });
      }
    })();
  }, [api, machines, searchParams, router, openCreate]);

  useEffect(() => {
    if (isLoading || !fromServerRef.current) return;
    setAutomationCache({ automations, machines, catalog });
  }, [isLoading, automations, machines, catalog]);

  const handleSaved = useCallback((saved: AutomationResponse) => {
    setAutomations((prev) => upsert(prev, saved));
    setSelection(saved);
  }, []);

  const togglePause = useCallback(
    async (a: AutomationResponse) => {
      if (!api) return;
      const next = !a.enabled;
      const optimistic = { ...a, enabled: next };
      setAutomations((prev) => prev.map((x) => (x.id === a.id ? optimistic : x)));
      setSelection((sel) =>
        sel !== 'new' && sel?.id === a.id ? optimistic : sel,
      );
      try {
        const updated = await api.updateAutomation(a.id, { enabled: next });
        setAutomations((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
        setSelection((sel) => (sel !== 'new' && sel?.id === updated.id ? updated : sel));
      } catch (err) {
        console.error('Failed to toggle automation:', err);
        setAutomations((prev) => prev.map((x) => (x.id === a.id ? a : x)));
        setSelection((sel) => (sel !== 'new' && sel?.id === a.id ? a : sel));
        toast.error(`Couldn't ${next ? 'resume' : 'pause'} “${a.title}”`, { description: refusalReason(err) });
        void refresh();
      }
    },
    [api, refresh],
  );

  // Drag-to-reorder: `rendered` is one group's on-screen rows in their new
  // order. Move them now, then save the whole order (it is the viewer's own,
  // so a collaborator's rows move too). On failure refetch too: the save may
  // have landed.
  const reorder = useCallback(
    (rendered: string[]) => {
      if (!api) return;
      const next = reorderRows(automations, rendered);
      setAutomations(next);
      const save = api
        .setAutomationOrder(next.map((a) => a.id))
        .catch((err) => {
          console.error('Failed to save automation order:', err);
          orderSaveRef.current = null;
          setAutomations(automations);
          toast.error("Couldn't save the new order", { description: refusalReason(err) });
          void refresh();
        })
        .finally(() => {
          if (orderSaveRef.current === save) orderSaveRef.current = null;
        });
      orderSaveRef.current = save;
    },
    [api, automations, refresh],
  );

  const deleteAutomation = useCallback(
    async (a: AutomationResponse) => {
      if (!api) return;
      const before = automations;
      setAutomations((prev) => prev.filter((x) => x.id !== a.id));
      setSelection((sel) => (sel !== 'new' && sel?.id === a.id ? null : sel));
      try {
        await api.deleteAutomation(a.id);
      } catch (err) {
        console.error('Failed to delete automation:', err);
        setAutomations(before);
        toast.error(`Couldn't delete “${a.title}”`, { description: refusalReason(err) });
      }
    },
    [api, automations],
  );

  // "Run now" on an automation that runs in a session continues it the way
  // the scheduler does: the prompt as a message while its agent is live, else
  // a resume that carries the prompt (and a message after all if the daemon
  // finds the agent still running).
  const continueSession = useCallback(
    async (a: AutomationResponse, sessionId: string) => {
      if (!api) return;
      const instance = await api.getInstanceDetail(sessionId, 1);
      if (instance.live_state !== 'live') {
        const { alreadyRunning } = await resumeSession(instance, { prompt: a.prompt });
        if (!alreadyRunning) return;
      }
      await api.createUserMessage(sessionId, { content: a.prompt });
    },
    [api],
  );

  // "Run now" reuses the new-session spawn path (rpc_router is server-process
  // local), then records the outcome so it shows in Run history.
  const runNow = useCallback(
    async (a: AutomationResponse) => {
      // Only the author's own rows carry a machine; a shared row never runs.
      const machineId = a.machine_id;
      if (!api) return;
      if (!machineId) {
        if (!a.owner) {
          toast.error(`Couldn't run “${a.title}”`, {
            description: 'It has no machine to run on. Choose one first.',
          });
        }
        return;
      }
      setBusyId(a.id);
      // Open this automation's panel (if not already) so the run surfaces in
      // its Run history.
      setSelection((sel) => (sel !== 'new' && sel?.id === a.id ? sel : a));
      // A linked automation runs its saved agent as it is now, the same as a
      // scheduled fire: the agent's current config, and its id, from which the
      // server adds the agent's instructions and stamps the session as that
      // agent. The stored snapshot is only the fallback (agent not loaded here,
      // or archived — the server then ignores the id too).
      const profile = a.agent_profile_id
        ? agentProfiles.find((p) => p.id === a.agent_profile_id && !p.is_archived)
        : undefined;
      const config = profile
        ? ({ ...profile.config, agent: profile.agent } as unknown as SessionConfig)
        : (a.session_config as unknown as SessionConfig);
      const spawn = resolveWorktreeSpawn({
        mode: a.worktree?.mode ?? 'none',
        baseDirectory: a.directory,
        selectedWorktreePath: a.worktree?.path,
      });
      try {
        if (a.agent_instance_id) {
          await continueSession(a, a.agent_instance_id);
          await api
            .recordAutomationRun(a.id, {
              status: 'fired',
              agent_instance_id: a.agent_instance_id,
            })
            .catch(() => {});
          setHistoryKey((k) => k + 1);
          void refresh();
          return;
        }
        const result = await getWsClient().callRpc(machineId, 'spawn-session', {
          directory: spawn.directory,
          agent: config.agent,
          metadata: toSpawnMetadata(config, a.prompt),
          ...(spawn.worktree ? { worktree: spawn.worktree } : {}),
          ...(a.agent_profile_id ? { agent_profile_id: a.agent_profile_id } : {}),
          automation_run: true,
        });
        if (result.error) {
          await api
            .recordAutomationRun(a.id, { status: 'failed', detail: String(result.error) })
            .catch(() => {});
          console.error('Failed to run automation:', result.error);
          toast.error(`Couldn't run “${a.title}”`);
          setHistoryKey((k) => k + 1);
          void refresh();
          return;
        }
        const instanceId = String(result.agent_instance_id ?? '');
        // The spawn RPC returns before the agent self-registers, so its
        // agent_instances row may not exist yet. Wait (bounded) for it to
        // appear so the backend's record_run can link the run — otherwise it
        // drops the link and the Run history row has no ↗ session to open.
        // Mirrors the scheduler's _await_instance.
        let linkedId: string | null = null;
        if (instanceId) {
          const deadline = Date.now() + 8000;
          while (Date.now() < deadline) {
            try {
              await api.getInstanceDetail(instanceId);
              linkedId = instanceId;
              break;
            } catch {
              await new Promise((r) => setTimeout(r, 500));
            }
          }
        }
        await api
          .recordAutomationRun(a.id, {
            status: 'fired',
            agent_instance_id: linkedId,
          })
          .catch(() => {});
        setHistoryKey((k) => k + 1);
        void refresh();
      } catch (err) {
        const code =
          err instanceof RpcError ? err.code : err instanceof Error ? err.message : 'error';
        const offline = code === 'no_handler' || code === 'not_connected';
        await api
          .recordAutomationRun(a.id, {
            status: offline ? 'missed_offline' : 'failed',
            detail: code,
          })
          .catch(() => {});
        console.error('Failed to run automation:', err);
        const machine = machines.find((m) => m.machine_id === machineId);
        toast.error(`Couldn't run “${a.title}”`, {
          description:
            code === 'no_handler'
              ? `${machine ? machineDisplayName(machine) : 'Its machine'} is offline.`
              : refusalReason(err),
        });
        setHistoryKey((k) => k + 1);
        void refresh();
      } finally {
        setBusyId(null);
      }
    },
    [api, refresh, agentProfiles, machines, continueSession],
  );

  const selectedId = selection && selection !== 'new' ? selection.id : null;
  const panelOpen = selection !== null;

  // The picked projects in the picker's order, and whether "No project" is one.
  const filterProjects = useMemo(
    () => projects.filter((p) => projectFilter.has(p.id)),
    [projects, projectFilter],
  );
  const filterUnfiled = projectFilter.has(NO_PROJECT);
  // Tick a project (or "No project") in or out. Writes back from the narrowed
  // set, so a project that went away drops out on the next tick.
  const toggleProject = useCallback(
    (value: string) => {
      const next = new Set(projectFilter);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      setProjectPicks(next);
    },
    [projectFilter],
  );
  const rows =
    projectFilter.size === 0
      ? automations
      : automations.filter((a) => matchesProjectFilter(a, projectFilter));
  const recurringItems = recurringOptions(rows, scheduleFilter);
  // The filter button names what is narrowed: "Paused · Weekly", or "All".
  const filterLabel =
    [
      filter !== 'all' && FILTER_LABELS[filter],
      scheduleFilter !== 'all' && SCHEDULE_FILTER_LABELS[scheduleFilter],
    ]
      .filter(Boolean)
      .join(' · ') || 'All';
  // The picker button names every project, the one picked, or how many are
  // picked, with their names in its tooltip (as on Tasks).
  const pickerLabel =
    projectFilter.size === 0
      ? 'All projects'
      : projectFilter.size === 1
        ? filterUnfiled
          ? NO_PROJECT_LABEL
          : (filterProjects[0]?.name ?? 'Project')
        : `${projectFilter.size} projects`;
  const pickerTitle =
    projectFilter.size > 1
      ? [
          ...filterProjects.map((p) => projectLabel(p)),
          ...(filterUnfiled ? [NO_PROJECT_LABEL] : []),
        ].join(', ')
      : pickerLabel;

  // "New automation" with projects picked starts in the first of them that
  // has a folder on one of your machines (an online one first), when you have
  // one checked out.
  const createHere = useCallback(() => {
    const target = newAutomationFolder(filterProjects, machines);
    if (!target) {
      openCreate();
      return;
    }
    openCreate({
      id: `project-${target.project.id}`,
      icon: AutomationIcon,
      title: '',
      description: '',
      prompt: '',
      machineId: target.machineId,
      directory: target.directory,
    });
  }, [machines, openCreate, filterProjects]);

  // Draggable divider between the list and the detail panel. Only meaningful
  // while the panel is open; persisted so the split survives navigation.
  const [listWidth, setListWidth] = useState(380);
  const listWidthRef = useRef(listWidth);
  listWidthRef.current = listWidth;

  useEffect(() => {
    const saved = Number(window.localStorage.getItem('automation:listWidth'));
    if (saved >= 280 && saved <= 720) setListWidth(saved);
  }, []);

  const startDrag = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = listWidthRef.current;
    let latest = startW;
    const onMove = (ev: MouseEvent) => {
      latest = Math.max(280, Math.min(720, startW + (ev.clientX - startX)));
      setListWidth(latest);
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.style.userSelect = '';
      try {
        window.localStorage.setItem('automation:listWidth', String(Math.round(latest)));
      } catch {
        /* ignore */
      }
    };
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, []);

  return (
    <main className="flex h-full overflow-hidden">
      {/* List column — full width until an automation/panel is open. A size
          container: its width is the user's divider drag, not the window's, so
          the header below adapts to it with container queries. */}
      <div
        className="@container flex min-w-0 shrink-0 flex-col"
        style={panelOpen ? { width: listWidth } : { flex: 1 }}
      >
        {/* On desktop this header is the window titlebar: a drag region with the
            controls opting back out via NO_DRAG (and `PageHeaderLead` leaving
            room for the window's corner). As the column narrows, labels
            give way to icons and the title truncates; `overflow-hidden` is the
            backstop that keeps it from ever painting into the detail panel. */}
        <div
          style={DRAG_REGION}
          className="flex h-11 shrink-0 items-center gap-2 overflow-hidden border-b border-border px-4"
        >
          <PageHeaderLead className="-ml-2" />
          <AutomationIcon className="hidden h-4 w-4 shrink-0 text-muted-foreground sm:block" />
          <h1 className="min-w-0 truncate text-sm font-medium">Automations</h1>
          {/* Projects: which automations the list shows, beside the title like
              the Tasks picker. Projects are ticked in place (the menu stays
              open) and the list shows any of them. With its label shown it
              truncates; icon-only (the narrowest list) it keeps its size and
              the title gives way. */}
          <div style={NO_DRAG} className="flex min-w-0 items-center @max-xs:shrink-0">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  // `shrink` undoes Button's shrink-0, so a long project name
                  // truncates instead of pushing "New" out of the header.
                  className="h-7 min-w-0 max-w-[220px] shrink cursor-pointer gap-1.5 text-xs"
                  title={pickerTitle}
                  aria-label={`Projects: ${pickerTitle}`}
                >
                  {/* One project draws its own icon (a folder by default); every
                      project and several draw the stacked folders. */}
                  {projectFilter.size === 1 ? (
                    <ProjectIcon project={filterUnfiled ? null : filterProjects[0]} />
                  ) : (
                    <Folders className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate @max-xs:hidden">{pickerLabel}</span>
                  {projectFilter.size > 1 && (
                    <span className="tabular-nums @xs:hidden">{projectFilter.size}</span>
                  )}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="custom-scrollbar max-h-80 w-60 overflow-y-auto text-xs"
              >
                <DropdownMenuCheckboxItem
                  checked={projectFilter.size === 0}
                  onCheckedChange={() => setProjectPicks(new Set())}
                  className={PROJECT_ITEM_CLASS}
                >
                  <Folders className="size-3.5 text-muted-foreground" />
                  All projects
                </DropdownMenuCheckboxItem>
                <DropdownMenuSeparator />
                {pickableProjects.map((p) => (
                  <DropdownMenuCheckboxItem
                    key={p.id}
                    checked={projectFilter.has(p.id)}
                    onCheckedChange={() => toggleProject(p.id)}
                    onSelect={keepMenuOpen}
                    className={PROJECT_ITEM_CLASS}
                  >
                    <ProjectIcon project={p} />
                    <span className="truncate">{projectLabel(p)}</span>
                  </DropdownMenuCheckboxItem>
                ))}
                {/* Yours that sit in no project, pinned last like the Tasks picker. */}
                <DropdownMenuCheckboxItem
                  checked={filterUnfiled}
                  onCheckedChange={() => toggleProject(NO_PROJECT)}
                  onSelect={keepMenuOpen}
                  className={PROJECT_ITEM_CLASS}
                >
                  <ProjectIcon project={null} />
                  {NO_PROJECT_LABEL}
                </DropdownMenuCheckboxItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {/* Never shrinks: its buttons are icons at narrow widths already, and
              squeezing it would clip "New" at the column's edge. */}
          <div style={NO_DRAG} className="ml-auto flex shrink-0 items-center gap-2">
            {/* Status and schedule share one menu: the list column can be as
                narrow as 280px, which has no room for another button. */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 shrink-0 cursor-pointer gap-1.5 text-xs"
                  title={`Show: ${filterLabel}`}
                  aria-label={`Show: ${filterLabel}`}
                >
                  <ListFilter className="size-3.5 text-muted-foreground" />
                  <span className="@max-sm:hidden">{filterLabel}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44 text-xs">
                <DropdownMenuLabel className="text-[0.8rem] font-normal text-muted-foreground">
                  Status
                </DropdownMenuLabel>
                {(Object.keys(FILTER_LABELS) as AutomationFilter[]).map((f) => (
                  <DropdownMenuItem key={f} onSelect={() => setFilter(f)}>
                    {FILTER_LABELS[f]}
                    {filter === f && <Check className="ml-auto h-3 w-3" />}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-[0.8rem] font-normal text-muted-foreground">
                  Schedule
                </DropdownMenuLabel>
                {/* Recurring's cadences, then Custom, sit indented under it;
                    only the ones the listed rows use are offered. */}
                {(['all', 'once', 'recurring', ...recurringItems] as ScheduleFilter[]).map((f) => (
                  <DropdownMenuItem
                    key={f}
                    // `data-inset="false"` still indents; undefined drops it.
                    inset={recurringItems.includes(f as RecurringOption) ? true : undefined}
                    onSelect={() => setScheduleFilter(f)}
                  >
                    {SCHEDULE_FILTER_LABELS[f]}
                    {scheduleFilter === f && <Check className="ml-auto h-3 w-3" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <SortMenu sort={sort} onChange={updateSort} />
            <Button
              size="sm"
              className="h-7 shrink-0 cursor-pointer gap-1 text-xs"
              onClick={createHere}
              disabled={!api}
              aria-label="New automation"
              title="New automation"
            >
              <Plus className="size-3.5" />
              <span className="@max-lg:hidden">New automation</span>
            </Button>
          </div>
        </div>

        {isLoading && loadFailure ? (
          <LoadError title="Couldn't load your automations" failure={loadFailure} onRetry={retryLoad} />
        ) : isLoading ? (
          <AutomationListSkeleton />
        ) : projectFilter.size === 0 && automations.length === 0 ? (
          <AutomationEmptyState
            onPick={(t) => openCreate(t)}
            onScratch={() => openCreate()}
            disabled={!api}
            compact={panelOpen}
          />
        ) : (
          <AutomationList
            className={revealClass}
            automations={rows}
            // Grouped under each project unless the list is one project's.
            groupProjects={projectFilter.size === 1 ? null : projects}
            emptyLabel={
              projectFilter.size > 1
                ? 'No automations in these projects yet.'
                : projectFilter.size === 1 && !filterUnfiled
                  ? 'No automations in this project yet.'
                  : undefined
            }
            filter={filter}
            scheduleFilter={scheduleFilter}
            sortBy={sortBy}
            sortDirection={sortDirection}
            selectedId={selectedId}
            onSelect={(a) => setSelection(a)}
            onRunNow={runNow}
            onTogglePause={togglePause}
            onDelete={(a) => setDeleteTarget(a)}
            onReorder={reorder}
            busyId={busyId}
          />
        )}
      </div>

      {/* Detail / create panel — only rendered when open, with a drag handle. */}
      {panelOpen && (
        <>
          {/* Thin divider with a wider invisible hit area for grabbing. */}
          <div
            onMouseDown={startDrag}
            className="relative w-px shrink-0 cursor-col-resize bg-border transition-colors hover:bg-primary/40 before:absolute before:inset-y-0 before:-left-1.5 before:-right-1.5 before:content-['']"
            title="Drag to resize"
          />
          <div className="motion-panel-in min-w-0 flex-1">
            {selection !== 'new' && isShared(selection) ? (
              <SharedDetailPanel
                key={selection.id}
                api={api!}
                automation={selection}
                project={projects.find((p) => p.id === selection.project_id) ?? null}
                catalog={catalog}
                onClose={() => setSelection(null)}
              />
            ) : (
            <DetailPanel
              key={
                selection === 'new'
                  ? `new-${newTemplate?.id ?? 'scratch'}`
                  : (selection as AutomationResponse).id
              }
              api={api!}
              automation={selection === 'new' ? null : (selection as AutomationResponse)}
              template={selection === 'new' ? newTemplate : null}
              machines={machines}
              projects={projects}
              catalog={catalog}
              onSaved={handleSaved}
              onClose={() => setSelection(null)}
              runHistoryRefreshKey={historyKey}
            />
            )}
          </div>
        </>
      )}

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <DialogContent className="font-mono">
          <DialogHeader>
            <DialogTitle>Delete Automation</DialogTitle>
            <DialogDescription>
              Are you sure you want to delete this automation? This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          {deleteTarget?.title && (
            <div className="p-3 border rounded-md bg-muted/50">
              <div className="font-medium text-sm">{deleteTarget.title}</div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              data-dialog-confirm
              variant="destructive"
              onClick={() => {
                const target = deleteTarget;
                setDeleteTarget(null);
                if (target) void deleteAutomation(target);
              }}
              className="text-destructive-foreground"
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  );
}
