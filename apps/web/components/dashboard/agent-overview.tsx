'use client';

import { useMemo, useState, type ReactNode } from 'react';
import useSWR from 'swr';
import { ChevronRight, CirclePlay, Clock, Laptop, ListTodo, Pause, Pencil, Trash2, Users } from 'lucide-react';

import { shortSchedule } from '@/app/dashboard/automation/lib/frequency';
import {
  DOCUMENT_TITLES,
  canWriteDocument,
  emptyDocumentHint,
} from '@/components/dashboard/agent-document-pane';
import type { AgentLook } from '@/components/dashboard/agent-look-picker';
import { AgentModelPicker } from '@/components/dashboard/agent-model-picker';
import { AgentProjectChip, agentProjects } from '@/components/dashboard/agent-project-chip';
import { AutomationIcon } from '@/components/dashboard/automation-icon';
import { AvatarEditor } from '@/components/dashboard/avatar-editor';
import { DeleteAgentDialog } from '@/components/dashboard/delete-agent-dialog';
import { ChipDropdown, SessionModeChip, TickItem } from '@/components/dashboard/session-config-dropdown';
import { Button } from '@/components/ui/button';
import { Collapse } from '@/components/ui/collapse';
import { IconSwap } from '@/components/ui/icon-swap';
import { MessageMarkdown } from '@/components/ui/message-markdown';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import { TextSwap } from '@/components/ui/swap';
import { Switch } from '@/components/ui/switch';
import { ReferenceLink } from '@/components/workspace/reference-link';
import { agentBackground, agentCharacter } from '@/lib/agent-characters';
import { machineForAgent } from '@/lib/agent-chat';
import { setAgentPaused } from '@/lib/agent-pause';
import {
  getBackendAPI,
  refusalReason,
  type AgentDocumentName,
  type AgentProfile,
  type AgentProfileInput,
  type TeamSummary,
} from '@/lib/backend-api';
import { useRunPicker } from '@/lib/hooks/use-run-picker';
import { machineDisplayName } from '@/lib/machine-display';
import { isDesktopLocal } from '@/lib/runtime-config';
import { storedSessionConfig } from '@/lib/session-resume';
import { canManageTeam } from '@/lib/team-settings';
import { toast } from '@/lib/toast';
import { useAgentDocument, useAgentDocumentDraft } from '@/lib/use-agent-document';
import { agentPrincipal, memoryLines, showAgentProfile } from '@/lib/use-agent-profiles';
import { useAgentSchedule } from '@/lib/use-agent-schedule';
import { useAgentTasks } from '@/lib/use-agent-tasks';
import { useLocalMachineId } from '@/lib/use-is-local-machine';
import { useMachines } from '@/lib/use-machines';
import { useProjects } from '@/lib/use-projects';
import { TEAMS_KEY } from '@/lib/use-team-invitations';
import { cn } from '@/lib/utils';

// How many tasks assigned to it an agent works on at once. The API takes 1-5.
const MAX_CONCURRENT_CHOICES = [1, 2, 3, 4, 5] as const;

type Save = (input: AgentProfileInput) => Promise<void>;

/** Null while a photo or an emoji covers the drawn character. */
function lookOf(profile: AgentProfile): AgentLook | null {
  if (profile.avatar_image_uri || profile.emoji) return null;
  const character = agentCharacter(profile.id, profile.character);
  return { character: character.id, background: agentBackground(character, profile.color) };
}

/** Who an agent is and how it is set up. What is changed here is saved at once. */
export function AgentOverview({
  profile,
  onShowDocument,
  onShowTasks,
  onShowSessions,
  onDelete,
}: {
  profile: AgentProfile;
  onShowDocument: (name: AgentDocumentName) => void;
  onShowTasks: () => void;
  onShowSessions: () => void;
  onDelete: () => void;
}) {
  const [asksToDelete, setAsksToDelete] = useState(false);
  const editable = profile.can_edit !== false;

  const change = async (write: () => Promise<AgentProfile>): Promise<void> => {
    try {
      showAgentProfile(await write());
    } catch (err) {
      console.error('Failed to save agent:', err);
      showAgentProfile(profile);
      toast.error("Couldn't save the change", { description: refusalReason(err) });
    }
  };
  const save: Save = (input) => change(() => getBackendAPI(true).updateAgentProfile(profile.id, input));

  return (
    <div className="custom-scrollbar h-full overflow-y-auto font-mono">
      <div className="mx-auto max-w-2xl space-y-7 px-5 pb-10 pt-5">
        <Identity profile={profile} editable={editable} change={change} save={save} />
        <RunsOn profile={profile} editable={editable} save={save} />
        <DocumentSection
          profile={profile}
          name="instructions"
          previewClassName="max-h-60"
          onShow={() => onShowDocument('instructions')}
        />
        <DocumentSection
          profile={profile}
          name="memory"
          aside={profile.memory_lines ? memoryLines(profile) : undefined}
          previewClassName="max-h-40"
          onShow={() => onShowDocument('memory')}
        >
          {editable && <TidiesMemory profile={profile} save={save} />}
        </DocumentSection>
        <Schedule profile={profile} />
        <Tasks profile={profile} editable={editable} save={save} onShow={onShowTasks} />
        <Sessions profile={profile} onShow={onShowSessions} />
        {editable && <Owner profile={profile} save={save} />}
        {editable && (
          <Button
            variant="ghost"
            size="sm"
            className="-mx-2 h-8 cursor-pointer gap-2 px-2 text-xs text-muted-foreground hover:text-destructive has-[>svg,>[data-icon]]:px-2"
            onClick={() => setAsksToDelete(true)}
          >
            <Trash2 className="size-3.5" />
            Delete agent
          </Button>
        )}
      </div>
      <DeleteAgentDialog
        profile={asksToDelete ? profile : null}
        onClose={() => setAsksToDelete(false)}
        onConfirm={onDelete}
      />
    </div>
  );
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="mb-1.5 flex min-h-6 items-center justify-between gap-3">
        <h3 className="text-[0.8rem] font-normal text-muted-foreground">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Identity({
  profile,
  editable,
  change,
  save,
}: {
  profile: AgentProfile;
  editable: boolean;
  change: (write: () => Promise<AgentProfile>) => Promise<void>;
  save: Save;
}) {
  const [name, setName] = useState<string | null>(null);
  const keepName = () => {
    const typed = name?.trim();
    setName(null);
    if (typed && typed !== profile.name) {
      showAgentProfile({ ...profile, name: typed });
      void save({ name: typed });
    }
  };
  const api = getBackendAPI(true);
  if (!editable) {
    return (
      <div className="flex items-center gap-3.5">
        <PrincipalAvatar principal={agentPrincipal(profile)} size="lg" />
        <div className="min-w-0">
          <h2 className="truncate text-base font-medium">{profile.name}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            A team&apos;s agent. Everyone on the team can talk to it; the team&apos;s owner and admins set it up.
          </p>
        </div>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-3.5">
      <AvatarEditor
        principal={agentPrincipal(profile)}
        onUploadImage={(file) => change(() => api.uploadAgentProfileAvatar(profile.id, file))}
        onRemoveImage={() => change(() => api.deleteAgentProfileAvatar(profile.id))}
        onSetEmoji={(emoji) => save({ emoji })}
        onClearEmoji={() => save({ emoji: null })}
        look={lookOf(profile)}
        onPickLook={({ character, background }) =>
          change(async () => {
            if (profile.avatar_image_uri) await api.deleteAgentProfileAvatar(profile.id);
            return api.updateAgentProfile(profile.id, { character, color: background, emoji: null });
          })
        }
      />
      <input
        type="text"
        aria-label="Name"
        value={name ?? profile.name}
        maxLength={64}
        onChange={(event) => setName(event.target.value)}
        onBlur={keepName}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
        className="-mx-2 w-full min-w-0 rounded-md bg-transparent px-2 py-1 text-base font-medium outline-none transition-colors hover:bg-foreground/[0.04] focus:bg-foreground/[0.06]"
      />
    </div>
  );
}

function RunsOn({ profile, editable, save }: { profile: AgentProfile; editable: boolean; save: Save }) {
  const { machines = [] } = useMachines();
  const { id: localMachineId } = useLocalMachineId();
  const own = machines.find(({ machine_id }) => machine_id === profile.default_machine_id);
  const { projects } = useProjects();
  const project = projects?.find(({ id }) => id === profile.default_project_id) ?? null;
  const projectsOn = (machineId: string | null) =>
    agentProjects(projects ?? [], { teamId: profile.team_id ?? null, machineId });
  const moveTo = (machineId: string) => {
    const leavesProject = project && !projectsOn(machineId).includes(project);
    void save({ default_machine_id: machineId, ...(leavesProject ? { default_project_id: null } : {}) });
  };
  const stored = useMemo(() => storedSessionConfig(profile.agent, profile.config), [profile.agent, profile.config]);
  const { run, modes, mode, onPickMode } = useRunPicker({
    machine: machineForAgent(profile, machines, localMachineId),
    value: stored,
    onChange: (next) => void save({ agent: next.agent, config: { ...next } }),
  });
  return (
    <Section title="Runs on">
      <div className="-mx-2 flex min-w-0 flex-wrap items-center gap-1">
        {!profile.team_id && machines.length > 0 && (
          <ChipDropdown
            title="Computer"
            disabled={!editable}
            side="bottom"
            contentClassName="w-56"
            chip={
              <>
                <Laptop className="size-3.5 shrink-0" />
                <span className="min-w-0 truncate">{own ? machineDisplayName(own) : 'Any computer'}</span>
              </>
            }
          >
            {(close) =>
              machines.map((option) => (
                <TickItem
                  key={option.machine_id}
                  label={machineDisplayName(option)}
                  isSelected={option.machine_id === profile.default_machine_id}
                  isPending={false}
                  onClick={() => {
                    close();
                    moveTo(option.machine_id);
                  }}
                />
              ))
            }
          </ChipDropdown>
        )}
        <AgentModelPicker {...run} side="bottom" disabled={!editable} />
        <SessionModeChip
          side="bottom"
          disabled={!editable}
          permissionModes={modes}
          currentPermissionMode={mode}
          onPermissionModeChange={onPickMode}
        />
        <AgentProjectChip
          options={projectsOn(own?.machine_id ?? null)}
          project={project}
          onPick={(picked) => void save({ default_project_id: picked?.id ?? null })}
          disabled={!editable}
          side="bottom"
        />
      </div>
    </Section>
  );
}

function DocumentSection({
  profile,
  name,
  aside,
  previewClassName,
  onShow,
  children,
}: {
  profile: AgentProfile;
  name: AgentDocumentName;
  aside?: string;
  previewClassName: string;
  onShow: () => void;
  children?: ReactNode;
}) {
  const { document } = useAgentDocument(profile.id, name);
  const { draft } = useAgentDocumentDraft(profile.id, name);
  const content = draft?.content ?? document?.content ?? '';
  const title = DOCUMENT_TITLES[name];
  const canWrite = canWriteDocument(name, profile);
  return (
    <Section
      title={title}
      aside={
        <span className="text-[11px] text-muted-foreground/70">{draft ? 'Changes not saved' : aside}</span>
      }
    >
      <div className="group/doc relative rounded-lg bg-foreground/[0.03] transition-colors hover:bg-foreground/[0.06] dark:bg-foreground/[0.04] dark:hover:bg-foreground/[0.07]">
        <div
          inert
          className={cn(
            'min-h-12 overflow-hidden px-3.5 py-3 text-xs leading-relaxed [&_:is(h1,h2,h3)]:text-sm [mask-image:linear-gradient(to_bottom,black_calc(100%-0.75rem),transparent)]',
            previewClassName,
          )}
        >
          {content ? (
            <MessageMarkdown>{content}</MessageMarkdown>
          ) : (
            <p className="leading-6 text-muted-foreground/60">{document && emptyDocumentHint(name, profile)}</p>
          )}
        </div>
        <button
          type="button"
          onClick={onShow}
          aria-label={canWrite ? `Edit ${title.toLowerCase()}` : `Open ${title.toLowerCase()}`}
          className="absolute inset-0 cursor-pointer rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {canWrite && (
            <span className="absolute right-3 top-0 flex h-12 items-center opacity-0 transition-opacity group-hover/doc:opacity-100">
              <Pencil className="size-3.5 text-muted-foreground" />
            </span>
          )}
        </button>
      </div>
      {children}
    </Section>
  );
}

function TidiesMemory({ profile, save }: { profile: AgentProfile; save: Save }) {
  return (
    <label
      title="After an hour's break in your chat, and when you start a new one"
      className="mt-1.5 flex cursor-pointer items-center justify-between gap-3 py-1 text-xs"
    >
      Tidy up automatically
      <Switch
        checked={profile.tidies_memory !== false}
        onCheckedChange={(tidies_memory) => {
          showAgentProfile({ ...profile, tidies_memory });
          void save({ tidies_memory });
        }}
      />
    </label>
  );
}

function Schedule({ profile }: { profile: AgentProfile }) {
  const { schedule, loaded, setEnabled } = useAgentSchedule(profile);
  const paused = !!profile.paused_at;
  return (
    <Section
      title="Schedule"
      aside={
        <Button
          variant="ghost"
          size="sm"
          className="-mr-2 h-6 cursor-pointer gap-1.5 px-2 text-xs"
          title={paused ? undefined : 'Its schedule and tasks wait until you resume it'}
          onClick={() => void setAgentPaused(profile, !paused)}
        >
          <IconSwap
            active={paused}
            from={<Pause className="size-3" />}
            to={<CirclePlay className="size-3" />}
          />
          <TextSwap>{paused ? 'Resume' : 'Pause'}</TextSwap>
        </Button>
      }
    >
      <Collapse open={paused}>
        <p className="pb-1.5 text-xs text-muted-foreground">
          Paused. Its schedule and tasks wait until you resume it. You can still talk to it.
        </p>
      </Collapse>
      {schedule.length > 0 ? (
        <ul className={cn('-mx-2 transition-opacity', paused && 'opacity-50')}>
          {schedule.map((automation) => (
            <li
              key={automation.id}
              className="flex items-center gap-3 rounded-md pr-2 transition-colors hover:bg-foreground/[0.04]"
            >
              <ReferenceLink
                kind="automation"
                id={automation.id}
                title={automation.title}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1.5 pl-2 text-xs"
              >
                <AutomationIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className={cn('min-w-0 flex-1 truncate transition-colors', !automation.enabled && 'text-muted-foreground')}>
                  {automation.title}
                </span>
                <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                  {shortSchedule(automation)}
                </span>
              </ReferenceLink>
              <Switch
                aria-label={`Run ${automation.title}`}
                checked={automation.enabled}
                onCheckedChange={(enabled) => void setEnabled(automation, enabled)}
              />
            </li>
          ))}
        </ul>
      ) : (
        loaded && (
          <p className="text-xs leading-relaxed text-muted-foreground/60">
            Nothing yet. Ask {profile.name} in the chat, for example to report to you every weekday at 9.
          </p>
        )
      )}
    </Section>
  );
}

function Tasks({
  profile,
  editable,
  save,
  onShow,
}: {
  profile: AgentProfile;
  editable: boolean;
  save: Save;
  onShow: () => void;
}) {
  const { tasks, loaded } = useAgentTasks(profile.id);
  return (
    <Section title="Tasks" aside={<ParallelTasks profile={profile} editable={editable} save={save} />}>
      {tasks.length > 0 ? (
        <ListRow icon={<ListTodo />} label="All tasks" onClick={onShow} />
      ) : (
        loaded && <p className="text-xs text-muted-foreground/60">None yet.</p>
      )}
    </Section>
  );
}

function ParallelTasks({ profile, editable, save }: { profile: AgentProfile; editable: boolean; save: Save }) {
  const limit = profile.max_concurrent_sessions;
  return (
    <div className="-mr-2">
      <ChipDropdown
        title="Parallel tasks"
        disabled={!editable}
        side="bottom"
        align="end"
        contentClassName="w-44"
        chip={<TextSwap>{`${limit} at a time`}</TextSwap>}
      >
        {(close) =>
          MAX_CONCURRENT_CHOICES.map((count) => (
            <TickItem
              key={count}
              label={`${count} at a time`}
              isSelected={count === limit}
              isPending={false}
              onClick={() => {
                close();
                if (count !== limit) void save({ max_concurrent_sessions: count });
              }}
            />
          ))
        }
      </ChipDropdown>
    </div>
  );
}

function Sessions({ profile, onShow }: { profile: AgentProfile; onShow: () => void }) {
  return (
    <Section title="Sessions">
      {profile.last_active_at ? (
        <ListRow icon={<Clock />} label="History" onClick={onShow} />
      ) : (
        <p className="text-xs text-muted-foreground/60">None yet.</p>
      )}
    </Section>
  );
}

/** Opens a list that has a tab of its own. */
function ListRow({ icon, label, onClick }: { icon: ReactNode; label: string; onClick: () => void }) {
  return (
    <div className="-mx-2">
      <button
        type="button"
        onClick={onClick}
        className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-foreground/[0.04] [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <ChevronRight />
      </button>
    </div>
  );
}

function Owner({ profile, save }: { profile: AgentProfile; save: Save }) {
  const { data: teams } = useSWR<TeamSummary[]>(
    isDesktopLocal() ? null : TEAMS_KEY,
    () => getBackendAPI(true).listTeams(),
    { shouldRetryOnError: false },
  );
  const choices = (teams ?? []).filter((team) => canManageTeam(team.role) || team.id === profile.team_id);
  if (choices.length === 0) return null;
  const owner = choices.find(({ id }) => id === profile.team_id);
  const pick = (teamId: string | null, close: () => void) => {
    close();
    if (teamId !== (profile.team_id ?? null)) void save({ team_id: teamId });
  };
  return (
    <Section title="Belongs to">
      <div className="-mx-2">
        <ChipDropdown
          title="Belongs to"
          side="bottom"
          contentClassName="w-56"
          chip={
            <>
              <Users className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate">{owner?.name ?? 'Only you'}</span>
            </>
          }
        >
          {(close) => (
            <>
              <TickItem label="Only you" isSelected={!owner} isPending={false} onClick={() => pick(null, close)} />
              {choices.map((team) => (
                <TickItem
                  key={team.id}
                  label={team.name}
                  isSelected={team.id === profile.team_id}
                  isPending={false}
                  onClick={() => pick(team.id, close)}
                />
              ))}
            </>
          )}
        </ChipDropdown>
      </div>
      <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground/70">
        Everyone on a team can talk to its agents, and they share one memory.
      </p>
    </Section>
  );
}
