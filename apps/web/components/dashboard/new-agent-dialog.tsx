'use client';

import { useMemo, useState } from 'react';
import { ChevronRight, Laptop, Loader2, X } from 'lucide-react';

import { AgentLookPicker, type AgentLook } from '@/components/dashboard/agent-look-picker';
import { AgentModelPicker } from '@/components/dashboard/agent-model-picker';
import { ChipDropdown, SessionModeChip, TickItem } from '@/components/dashboard/session-config-dropdown';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import { agentAvailability, firstInstalledAgent } from '@/lib/agent-availability';
import {
  AGENT_CATALOG_FALLBACK,
  loadPersistedSelection,
  type PersistedSelection,
  type SessionConfig,
} from '@/lib/agent-catalog';
import { agentCharacter, unusedCharacter } from '@/lib/agent-characters';
import { machineForAgent } from '@/lib/agent-chat';
import { getBackendAPI, refusalReason, type AgentProfile, type MachineSummary } from '@/lib/backend-api';
import { readAvailableAgents } from '@/lib/desktop-agent-scan';
import { useRunPicker } from '@/lib/hooks/use-run-picker';
import { useNow } from '@/lib/hooks/use-session-liveness';
import { machineDisplayName } from '@/lib/machine-display';
import { isMachineOnline } from '@/lib/session-liveness';
import { toast } from '@/lib/toast';
import { showAgentProfile, useAgentProfiles } from '@/lib/use-agent-profiles';
import { useLocalMachineId } from '@/lib/use-is-local-machine';
import { useMachines } from '@/lib/use-machines';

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
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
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
  const [pickedConfig, setPickedConfig] = useState<SessionConfig | null>(null);
  const value = useMemo(() => pickedConfig ?? defaultConfig(lastUsed, machine), [pickedConfig, lastUsed, machine]);
  const { config, run, modes, mode, onPickMode } = useRunPicker({ machine, value, onChange: setPickedConfig });

  const create = async () => {
    setCreating(true);
    try {
      const profile = await getBackendAPI(true).createAgentProfile({
        name: name.trim(),
        description: description.trim() || null,
        character: look.character,
        color: look.background,
        agent: config.agent,
        config: { ...config },
        ...(teamId ? { team_id: teamId } : { default_machine_id: machine?.machine_id ?? null }),
      });
      showAgentProfile(profile);
      onClose();
      onCreated(profile);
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
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label="Change avatar"
              title="Change avatar"
              className="shrink-0 cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <PrincipalAvatar
                principal={{ type: 'agent', id: 'new', name: null, ...look }}
                size="lg"
                className="size-12"
              />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-auto p-0">
            <AgentLookPicker value={look} onPick={setLook} />
          </PopoverContent>
        </Popover>
        <input
          type="text"
          value={name}
          maxLength={64}
          placeholder="Name"
          aria-label="Name"
          onChange={(event) => setName(event.target.value)}
          className="w-full min-w-0 bg-transparent text-lg font-semibold outline-none placeholder:text-muted-foreground/50"
        />
      </div>
      <textarea
        value={description}
        rows={3}
        aria-label="What does it do?"
        placeholder={"What does it do?\nFor example: watches our error reports and tells me what's new"}
        onChange={(event) => setDescription(event.target.value)}
        className="custom-scrollbar mt-4 block w-full resize-none bg-transparent px-5 text-sm leading-relaxed outline-none placeholder:text-muted-foreground/50"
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
        <div className="flex max-w-[45%] shrink-0">
          <AgentModelPicker {...run} />
        </div>
        <SessionModeChip permissionModes={modes} currentPermissionMode={mode} onPermissionModeChange={onPickMode} />
      </div>
      <div className="flex justify-end px-5 pb-4 pt-3">
        <Button data-dialog-confirm size="sm" disabled={!name.trim() || creating} onClick={() => void create()}>
          {creating && <Loader2 className="size-3.5 animate-spin" />}
          Create
        </Button>
      </div>
    </>
  );
}
