'use client';

import { startTransition, useEffect, useMemo, useState } from 'react';
import { ChevronRight, Laptop, Loader2, X } from 'lucide-react';

import type { AgentLook } from '@/components/dashboard/agent-look-picker';
import { AgentModelPicker } from '@/components/dashboard/agent-model-picker';
import { AgentProjectChip, agentProjects } from '@/components/dashboard/agent-project-chip';
import { AvatarEditor } from '@/components/dashboard/avatar-editor';
import { ChipDropdown, TickItem } from '@/components/dashboard/session-config-dropdown';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { PrincipalAvatarSrcProvider } from '@/components/ui/principal-avatar';
import { TextSwap } from '@/components/ui/swap';
import { agentAvailability, firstInstalledAgent } from '@/lib/agent-availability';
import {
  AGENT_CATALOG_FALLBACK,
  loadPersistedSelection,
  type PersistedSelection,
  type SessionConfig,
} from '@/lib/agent-catalog';
import { agentCharacter, unusedCharacter } from '@/lib/agent-characters';
import { machineForAgent } from '@/lib/agent-chat';
import { onAutoMode } from '@/lib/agent-modes';
import { getBackendAPI, refusalReason, type AgentProfile, type MachineSummary } from '@/lib/backend-api';
import { readAvailableAgents } from '@/lib/desktop-agent-scan';
import { useRunPicker } from '@/lib/hooks/use-run-picker';
import { useNow } from '@/lib/hooks/use-session-liveness';
import { isImeComposing } from '@/lib/ime';
import { machineDisplayName } from '@/lib/machine-display';
import type { Principal } from '@/lib/principals';
import { isMachineOnline } from '@/lib/session-liveness';
import { toast } from '@/lib/toast';
import { showAgentProfile, useAgentProfiles } from '@/lib/use-agent-profiles';
import { useLocalMachineId } from '@/lib/use-is-local-machine';
import { useMachines } from '@/lib/use-machines';
import { useProjects } from '@/lib/use-projects';

interface NewAgentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Whose agent it will be; null for the user's own. */
  teamId?: string | null;
  onCreated: (profile: AgentProfile) => void;
}

export function NewAgentDialog({ open, onOpenChange, ...rest }: NewAgentDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-w-[520px] flex-col gap-0 overflow-hidden p-0 font-mono sm:rounded-xl">
        <NewAgentForm {...rest} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

const NEW_AGENT = 'new';

/** The photo is still a file on this computer: it is uploaded once the agent exists. */
function newAgentPhoto({ id, avatarImageUri }: Principal): string | null {
  return (id === NEW_AGENT && avatarImageUri) || null;
}

function firstLook(profiles: readonly AgentProfile[]): AgentLook {
  const taken = new Set(profiles.map((profile) => agentCharacter(profile.id, profile.character).id));
  const { id, background } = unusedCharacter(taken);
  return { character: id, background };
}

/** What the last session was started with, if it can run on `machine`. */
function defaultConfig(lastUsed: PersistedSelection, machine: MachineSummary | null): SessionConfig {
  const available = agentAvailability(machine && readAvailableAgents(machine));
  const agent =
    lastUsed.lastAgent && available.isInstalled(lastUsed.lastAgent)
      ? lastUsed.lastAgent
      : (firstInstalledAgent(AGENT_CATALOG_FALLBACK.agents.map(({ id }) => id), available) ?? 'claude');
  return { ...lastUsed.perAgent[agent], agent };
}

function NewAgentForm({
  teamId = null,
  onCreated,
  onClose,
}: Pick<NewAgentDialogProps, 'teamId' | 'onCreated'> & { onClose: () => void }) {
  const { profiles } = useAgentProfiles();
  const [look, setLook] = useState(() => firstLook(profiles));
  const [emoji, setEmoji] = useState<string | null>(null);
  const [photo, setPhoto] = useState<{ file: File; url: string } | null>(null);
  useEffect(
    () => () => {
      if (photo) URL.revokeObjectURL(photo.url);
    },
    [photo],
  );
  const [name, setName] = useState('');
  const [instructions, setInstructions] = useState('');
  const [creating, setCreating] = useState(false);

  const now = useNow();
  const { machines = [] } = useMachines();
  const { id: localMachineId } = useLocalMachineId();
  const [lastUsed] = useState(loadPersistedSelection);
  const [pickedMachineId, setPickedMachineId] = useState<string | null>(null);
  const machine = machineForAgent(
    { default_machine_id: pickedMachineId },
    machines,
    localMachineId ?? lastUsed.lastMachineId ?? null,
    now,
  );
  const { projects = [] } = useProjects();
  const projectOptions = agentProjects(projects, { teamId, machineId: machine?.machine_id ?? null });
  const [pickedProjectId, setPickedProjectId] = useState<string | null>(null);
  const project = projectOptions.find(({ id }) => id === pickedProjectId) ?? null;
  const [pickedConfig, setPickedConfig] = useState<SessionConfig | null>(null);
  const value = useMemo(
    () => onAutoMode(pickedConfig ?? defaultConfig(lastUsed, machine)),
    [pickedConfig, lastUsed, machine],
  );
  const { config, run } = useRunPicker({ machine, value, onChange: setPickedConfig });

  const canCreate = !!name.trim() && !creating;
  const create = async () => {
    if (!canCreate) return;
    setCreating(true);
    try {
      const api = getBackendAPI(true);
      let profile = await api.createAgentProfile({
        name: name.trim(),
        system_prompt: instructions.trim() || null,
        character: look.character,
        color: look.background,
        emoji,
        agent: config.agent,
        config: { ...config },
        default_project_id: project?.id ?? null,
        ...(teamId ? { team_id: teamId } : { default_machine_id: machine?.machine_id ?? null }),
      });
      if (photo) {
        try {
          profile = await api.uploadAgentProfileAvatar(profile.id, photo.file);
        } catch (err) {
          console.error("Failed to upload the new agent's image:", err);
          toast.error("Couldn't upload the image", { description: refusalReason(err) });
        }
      }
      showAgentProfile(profile);
      // One transition with the navigation: the dialog stays until the agent's
      // page is there, not the page it was opened on.
      startTransition(() => {
        onCreated(profile);
        onClose();
      });
    } catch (err) {
      console.error('Failed to create agent:', err);
      toast.error("Couldn't create the agent", { description: refusalReason(err) });
      setCreating(false);
    }
  };

  return (
    <>
      <DialogTitle className="sr-only">New agent</DialogTitle>
      <div className="flex items-center justify-between px-5 pb-2 pt-3">
        <div className="flex items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">Agents</span>
          <ChevronRight className="size-3 text-muted-foreground/50" />
          <span className="font-medium">New agent</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="cursor-pointer rounded-sm p-1.5 opacity-70 transition-[opacity,background-color] hover:bg-accent/60 hover:opacity-100"
        >
          <X className="size-4" />
        </button>
      </div>
      <div className="flex items-center gap-3 px-5 pt-1">
        <PrincipalAvatarSrcProvider resolve={newAgentPhoto}>
          <AvatarEditor
            principal={{
              type: 'agent',
              id: NEW_AGENT,
              name: name.trim() || null,
              avatarImageUri: photo?.url,
              emoji,
              character: look.character,
              background: look.background,
            }}
            onUploadImage={(file) => {
              setPhoto({ file, url: URL.createObjectURL(file) });
              setEmoji(null);
            }}
            onRemoveImage={() => setPhoto(null)}
            onSetEmoji={(picked) => {
              setEmoji(picked);
              setPhoto(null);
            }}
            onClearEmoji={() => setEmoji(null)}
            look={photo || emoji ? null : look}
            onPickLook={(picked) => {
              setLook(picked);
              setEmoji(null);
              setPhoto(null);
            }}
          />
        </PrincipalAvatarSrcProvider>
        <input
          type="text"
          value={name}
          maxLength={64}
          placeholder="Name"
          aria-label="Name"
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !isImeComposing(event)) void create();
          }}
          className="w-full min-w-0 bg-transparent text-lg font-semibold outline-none placeholder:text-muted-foreground/50"
        />
      </div>
      <textarea
        value={instructions}
        rows={3}
        aria-label="What does it do?"
        placeholder={"What does it do?\nFor example: watches our error reports and tells me what's new"}
        onChange={(event) => setInstructions(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !isImeComposing(event)) void create();
        }}
        className="custom-scrollbar mt-4 block field-sizing-content max-h-[10lh] min-h-[3lh] w-full resize-none bg-transparent px-5 text-sm leading-relaxed outline-none placeholder:text-muted-foreground/50"
      />
      <div className="mt-3 flex items-center gap-1 px-3">
        {!teamId && machine && (
          <ChipDropdown
            title="Computer"
            chip={
              <>
                <Laptop className="size-3.5 shrink-0" />
                <span className="min-w-0 truncate">{machineDisplayName(machine)}</span>
              </>
            }
          >
            {(close) =>
              machines.map((option) => (
                <TickItem
                  key={option.machine_id}
                  label={machineDisplayName(option)}
                  trailing={isMachineOnline(option, now) ? undefined : 'Offline'}
                  isSelected={option.machine_id === machine.machine_id}
                  isPending={false}
                  onClick={() => {
                    close();
                    setPickedMachineId(option.machine_id);
                  }}
                />
              ))
            }
          </ChipDropdown>
        )}
        <AgentModelPicker {...run} />
        <AgentProjectChip
          options={projectOptions}
          project={project}
          onPick={(picked) => setPickedProjectId(picked?.id ?? null)}
        />
      </div>
      <div className="flex justify-end px-5 pb-4 pt-3">
        <Button data-dialog-confirm size="sm" disabled={!canCreate} onClick={() => void create()}>
          {creating && <Loader2 className="size-3.5 animate-spin" />}
          <TextSwap>{creating ? 'Creating' : 'Create'}</TextSwap>
        </Button>
      </div>
    </>
  );
}
