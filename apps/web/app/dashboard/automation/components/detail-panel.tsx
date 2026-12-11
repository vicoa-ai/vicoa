'use client';

import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { cn, toAbsolutePath } from '@/lib/utils';
import { isMachineOnline } from '@/lib/session-liveness';
import { notifyOnboardingProgress } from '@/lib/onboarding-progress';
import { planLimitFromError } from '@/lib/backend-api';
import { openUpgradeDialog } from '@/components/billing/upgrade-dialog';
import { toast } from '@/lib/toast';
import { Button } from '@/components/ui/button';
import { MentionPromptField } from '@/components/mention-prompt-field';
import type { AgentType } from '@/lib/constants/slash-commands';
import {
  AGENT_CATALOG_FALLBACK,
  catalogWithCachedModels,
  defaultsFor,
  reconcileAgainst,
  type AgentCatalog,
  type SessionConfig,
} from '@/lib/agent-catalog';
import type {
  AgentProfile,
  AutomationResponse,
  getBackendAPI,
  MachineAgentModelsCache,
  MachineSummary,
  ProjectResponse,
} from '@/lib/backend-api';
import { readAgentLabels } from '@/lib/desktop-provider-config';
import {
  automationToDraft,
  defaultScheduleDraft,
  draftToScheduleApi,
  isDraftComplete,
  summarizeSchedule,
  type ScheduleDraft,
} from '../lib/frequency';
import type { AutomationTemplate } from '../lib/templates';
import {
  automationState,
  isCompleted,
  summarizeCompleted,
  type AutomationState,
} from '../lib/state';
import { DetailsSection, type WorktreeDraft } from './details-section';
import type { SessionTarget } from './session-target-picker';
import { FrequencySection } from './frequency-section';
import { RunHistorySection } from './run-history-section';

type Api = ReturnType<typeof getBackendAPI>;

function recentDirsFor(m: MachineSummary | undefined): string[] {
  return m && Array.isArray(m.recent_directories) ? m.recent_directories : [];
}

function initialDirectory(m: MachineSummary | undefined): string {
  return recentDirsFor(m)[0] ?? m?.home_dir ?? '~/';
}

/** The session an automation runs in, as the editor holds it. */
interface TargetDraft {
  id: string;
  title: string;
  /** Known when picked from a list that carries the session's config. */
  agent?: string | null;
}

function targetOf(a: AutomationResponse): TargetDraft | null {
  if (!a.agent_instance_id) return null;
  return {
    id: a.agent_instance_id,
    title: a.agent_instance_name || 'Unnamed session',
    agent: typeof a.session_config.agent === 'string' ? a.session_config.agent : null,
  };
}

const STATE_LABELS: Record<AutomationState, string> = {
  active: 'Active',
  paused: 'Paused',
  completed: 'Completed',
};

export function DetailPanel({
  api,
  automation,
  template = null,
  machines,
  projects,
  catalog = AGENT_CATALOG_FALLBACK,
  onSaved,
  onClose,
  runHistoryRefreshKey,
}: {
  api: Api;
  /** null → create mode. */
  automation: AutomationResponse | null;
  /** Seeds create mode (title/prompt/schedule); ignored when editing. */
  template?: AutomationTemplate | null;
  machines: MachineSummary[];
  /** For the project-first folder picker. */
  projects: ProjectResponse[];
  catalog?: AgentCatalog;
  onSaved: (a: AutomationResponse) => void;
  onClose: () => void;
  runHistoryRefreshKey?: number;
}) {
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [machineId, setMachineId] = useState('');
  const [directory, setDirectory] = useState('');
  const [worktree, setWorktree] = useState<WorktreeDraft>({ mode: 'none', path: null });
  const [sessionConfig, setSessionConfig] = useState<SessionConfig>(() =>
    defaultsFor(catalog, 'claude'),
  );
  // Live reference to a saved agent (collab P1). Unlike a session — which can
  // only ever snapshot, being already running — an automation resolves its
  // agent at dispatch, so editing the agent changes what the next run does.
  const [agentProfileId, setAgentProfileId] = useState<string | null>(null);
  const [agentProfiles, setAgentProfiles] = useState<AgentProfile[]>([]);
  // Set ⇒ every run continues this session instead of starting a new one.
  const [targetSession, setTargetSession] = useState<TargetDraft | null>(null);
  const [schedule, setSchedule] = useState<ScheduleDraft>(() => defaultScheduleDraft());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Tracks unsaved edits so the Save button only appears when there's something
  // to save (create mode always shows Create).
  const [dirty, setDirty] = useState(false);

  // The selected machine's own model lists, so the agent chips offer what its
  // CLIs have (the new-session picker's source). Until they arrive, a stored
  // model the catalog doesn't list is kept as it is.
  const [machineModels, setMachineModels] = useState<
    { machineId: string; cache: MachineAgentModelsCache } | null
  >(null);
  useEffect(() => {
    if (!machineId) return;
    let cancelled = false;
    api
      .getMachineAgentModels(machineId)
      .catch((): MachineAgentModelsCache => ({ models: {}, modes: {} }))
      .then((cache) => {
        if (!cancelled) setMachineModels({ machineId, cache });
      });
    return () => {
      cancelled = true;
    };
  }, [api, machineId]);
  const machineListsLoaded = !!machineId && machineModels?.machineId === machineId;
  const listsMachine = machines.find((m) => m.machine_id === machineId);
  const editorCatalog = useMemo(
    () =>
      machineListsLoaded && machineModels
        ? catalogWithCachedModels(catalog, machineModels.cache.models, {
            modes: machineModels.cache.modes,
            labels: readAgentLabels(listsMachine),
          })
        : catalog,
    [catalog, machineListsLoaded, machineModels, listsMachine],
  );

  // Re-seed when the selected automation changes (or create mode opens).
  useEffect(() => {
    setError(null);
    setDirty(false);
    if (automation) {
      setTitle(automation.title);
      setPrompt(automation.prompt);
      setMachineId(automation.machine_id ?? '');
      setDirectory(automation.directory);
      setWorktree({
        mode: automation.worktree?.mode ?? 'none',
        path: automation.worktree?.path ?? null,
      });
      // Kept unlisted: the static catalog can't name a model only the
      // machine's lists have, and the editor shows the reconciled view anyway.
      setSessionConfig(
        reconcileAgainst(automation.session_config as unknown as SessionConfig, catalog, {
          keepUnlistedModel: true,
        }),
      );
      setAgentProfileId(automation.agent_profile_id ?? null);
      setTargetSession(targetOf(automation));
      setSchedule(automationToDraft(automation));
    } else {
      // A template may already know a machine/directory (e.g. seeded from a
      // task's linked project); honor it when it maps to a connected machine,
      // else fall back to the first machine's default directory.
      const templateMachine = template?.machineId
        ? machines.find((m) => m.machine_id === template.machineId)
        : undefined;
      const m = templateMachine ?? machines[0];
      setTitle(template?.title ?? '');
      setPrompt(template?.prompt ?? '');
      setMachineId(m?.machine_id ?? '');
      setDirectory(
        templateMachine && template?.directory ? template.directory : initialDirectory(m),
      );
      setWorktree({ mode: 'none', path: null });
      setSessionConfig(defaultsFor(catalog, 'claude'));
      setAgentProfileId(null);
      setTargetSession(null);
      setSchedule(
        template?.schedule
          ? { ...defaultScheduleDraft(), ...template.schedule }
          : defaultScheduleDraft(),
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [automation?.id, template?.id]);

  useEffect(() => {
    let cancelled = false;
    api.listAgentProfiles()
      .then((list) => { if (!cancelled) setAgentProfiles(list); })
      .catch(() => { /* additive: the free-form chips work without presets */ });
    return () => { cancelled = true; };
  }, [api]);

  // Every user edit marks the form dirty; `touch` wraps a setter to do so.
  const touch = <T,>(fn: (v: T) => void) => (v: T) => {
    fn(v);
    setDirty(true);
  };

  const patchSchedule = (p: Partial<ScheduleDraft>) => {
    setSchedule((prev) => ({ ...prev, ...p }));
    setDirty(true);
  };

  // Picking a session points the prompt's @-mentions at its machine and
  // folder. Going back to a new session keeps them, so a run that leaves the
  // session starts out where the session was.
  const onTargetSessionChange = (target: SessionTarget | null) => {
    setTargetSession(
      target ? { id: target.id, title: target.title, agent: target.agent } : null,
    );
    if (target) {
      setMachineId(target.machine_id);
      setDirectory(target.project);
    }
    setDirty(true);
  };

  const onMachineChange = (id: string) => {
    setMachineId(id);
    setDirectory(initialDirectory(machines.find((m) => m.machine_id === id)));
    setWorktree({ mode: 'none', path: null });
    setDirty(true);
  };

  // Mention/command context for the prompt field: the selected machine's live
  // index when it's online, else the CLI-synced DB copy (the machine an
  // automation targets is often asleep between runs).
  const selectedMachine = machines.find((m) => m.machine_id === machineId) ?? null;
  const machineOnline = selectedMachine ? isMachineOnline(selectedMachine) : false;
  const promptProjectPath = toAbsolutePath(directory.trim() || undefined, selectedMachine?.home_dir);
  const promptAgent = targetSession?.agent ?? sessionConfig.agent;
  const promptAgentType: AgentType =
    promptAgent === 'codex' ? 'codex' : promptAgent === 'opencode' ? 'opencode' : 'claude';

  const completed = automation ? isCompleted(automation) : false;

  const canSave =
    !!title.trim() &&
    !!prompt.trim() &&
    (!!targetSession || (!!machineId && !!directory.trim())) &&
    isDraftComplete(schedule) &&
    !saving;

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    // A session brings its own machine, folder and agent; the server takes
    // them from it, so only the target goes up.
    const base = targetSession
      ? {
          title: title.trim(),
          prompt: prompt.trim(),
          agent_instance_id: targetSession.id,
          ...draftToScheduleApi(schedule),
        }
      : {
          title: title.trim(),
          prompt: prompt.trim(),
          agent_instance_id: null,
          machine_id: machineId,
          directory: directory.trim(),
          worktree: { mode: worktree.mode, path: worktree.path },
          // Always sent, even when a profile is referenced: it doubles as the
          // fallback snapshot the scheduler runs off if the profile is later
          // archived or deleted, so a 3am run is never left without a config.
          session_config: sessionConfig as unknown as Record<string, unknown>,
          agent_profile_id: agentProfileId,
          ...draftToScheduleApi(schedule),
        };
    try {
      // A completed one-time automation has no fire time to resume from, so
      // the new time saved here is what brings it back: turn it on with it.
      const saved = automation
        ? await api.updateAutomation(
            automation.id,
            completed ? { ...base, enabled: true } : base,
          )
        : await api.createAutomation({ ...base, enabled: true });
      setDirty(false);
      onSaved(saved);
      if (!automation) notifyOnboardingProgress();
    } catch (err) {
      // Out of automations on this plan. The panel keeps everything the user
      // typed, so the dialog is a detour and not a loss: upgrade, close it,
      // press Create again. Inline too, because the dialog covers the toast.
      const limit = planLimitFromError(err);
      if (limit) {
        setError(limit.detail);
        toast.error("Couldn't create the automation", { description: limit.detail });
        openUpgradeDialog('automation_limit');
      } else {
        setError(err instanceof Error ? err.message : 'Failed to save automation');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
        {/* The label gives way (truncates) before Save and close do. */}
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          {automation ? STATE_LABELS[automationState(automation)] : 'New automation'}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {(!automation || dirty) && (
            <Button
              size="sm"
              className="h-7 gap-1 text-xs"
              onClick={handleSave}
              disabled={!canSave}
            >
              {saving ? 'Saving…' : automation ? 'Save' : 'Create'}
            </Button>
          )}
          <Button variant="ghost" size="icon" className="h-8 w-8" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Body */}
      <div className="custom-scrollbar flex-1 space-y-4 overflow-y-auto px-4 py-4">
        <input
          value={title}
          placeholder="Automation title"
          onChange={(e) => {
            setTitle(e.target.value);
            setDirty(true);
          }}
          className="w-full bg-transparent text-lg font-medium outline-none placeholder:text-muted-foreground/50"
        />
        <MentionPromptField
          value={prompt}
          onChange={(value) => {
            setPrompt(value);
            setDirty(true);
          }}
          agentType={promptAgentType}
          projectPath={promptProjectPath}
          machineId={machineOnline ? machineId : null}
          machine={selectedMachine}
          mentionsEnabled={!!directory.trim()}
          placeholder="Describe what the agent should do… @ for files, / for skills"
          className={cn(
            'min-h-[80px] w-full resize-y rounded-lg border border-border/60 bg-card/40 px-3 py-2',
            'text-sm outline-none placeholder:text-muted-foreground/50 focus-visible:ring-1 focus-visible:ring-ring',
          )}
        />

        <DetailsSection
          api={api}
          targetSession={targetSession}
          onTargetSessionChange={onTargetSessionChange}
          machines={machines}
          projects={projects}
          machineId={machineId}
          onMachineChange={onMachineChange}
          directory={directory}
          onDirectoryChange={touch(setDirectory)}
          worktree={worktree}
          onWorktreeChange={touch(setWorktree)}
          sessionConfig={sessionConfig}
          onSessionConfigChange={touch(setSessionConfig)}
          agentProfiles={agentProfiles}
          agentProfileId={agentProfileId}
          onAgentProfileChange={touch((profile: AgentProfile | null) => {
            setAgentProfileId(profile?.id ?? null);
            // Mirror the resolved config into the fallback snapshot right away,
            // so what the user sees is what a run would use if the link broke.
            if (profile) {
              setSessionConfig(
                reconcileAgainst(
                  { ...(profile.config as unknown as SessionConfig), agent: profile.agent },
                  editorCatalog,
                  { keepUnlistedModel: !machineListsLoaded },
                ),
              );
            }
          })}
          catalog={editorCatalog}
          keepUnlistedModel={!machineListsLoaded}
        />

        <FrequencySection draft={schedule} patch={patchSchedule} />

        {automation && (
          <RunHistorySection
            api={api}
            automationId={automation.id}
            title={automation.title}
            refreshKey={runHistoryRefreshKey}
          />
        )}

        {error && (
          <div className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </div>
        )}

        <p className="px-1 text-[11px] text-muted-foreground/70">
          {completed && automation
            ? `${summarizeCompleted(automation)}. Pick a new time and save to run it again.`
            : summarizeSchedule({
                schedule_kind: schedule.repeat === 'once' ? 'once' : 'recurring',
                frequency: draftToScheduleApi(schedule).frequency ?? null,
                next_run_at: automation?.next_run_at ?? null,
              } as AutomationResponse)}
        </p>
      </div>
    </div>
  );
}
