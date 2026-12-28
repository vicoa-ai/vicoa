'use client';

/**
 * One agent's pane: identity, configuration, instructions, run history.
 *
 * Edits save on blur rather than behind a Save button. There is no partially
 * valid agent (every field is independently meaningful, and the config chips
 * commit on click), so a form-level commit step would only add a way to lose
 * work by navigating away.
 *
 * A team's agent (§3.6) reads the same for everyone on the team, but only its
 * owner and admins can change it (`can_edit`); for anyone else the pane is
 * read-only. Whoever can edit an agent can also move it between their own
 * list and a team they administer.
 */

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CirclePlay, Laptop, Layers, Loader2, MessageCircle, NotebookPen, Pause, Trash2, X } from 'lucide-react';

import { AgentMemoryDialog } from '@/components/dashboard/agent-memory-pane';
import type { AgentLook } from '@/components/dashboard/agent-look-picker';
import { AvatarEditor } from '@/components/dashboard/avatar-editor';
import { SessionConfigEditor } from '@/components/dashboard/session-config-editor';
import { ChipDropdown, TickItem } from '@/components/dashboard/session-config-dropdown';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  reconcileAgainst,
  type AgentCatalog,
  type SessionConfig,
} from '@/lib/agent-catalog';
import type {
  AgentProfile,
  AgentProfileInput,
  TeamSummary,
  getBackendAPI,
} from '@/lib/backend-api';
import { agentBackground, agentCharacter } from '@/lib/agent-characters';
import { agentChatPath } from '@/lib/agent-chat-paths';
import { setAgentPaused } from '@/lib/agent-pause';
import { machineDisplayName } from '@/lib/machine-display';
import { canManageTeam } from '@/lib/team-settings';
import { useMachines } from '@/lib/use-machines';
import { agentPrincipal, memoryLines } from '@/lib/use-agent-profiles';
import { FieldGroup } from '../../automation/components/field-row';
import { RunHistorySection } from './run-history-section';

type Api = ReturnType<typeof getBackendAPI>;

/** A profile's stored `config` is already a SessionConfig — this only repairs
 *  stale ids against the live catalog, which is the whole reason the column is
 *  stored in that exact shape. A model the catalog doesn't list is kept: this
 *  page has no machine's lists, and the model may well be on one of them. */
function toSessionConfig(profile: AgentProfile, catalog: AgentCatalog): SessionConfig {
  return reconcileAgainst(
    { ...(profile.config as unknown as SessionConfig), agent: profile.agent },
    catalog,
    { keepUnlistedModel: true },
  );
}

/** Null while a photo or an emoji covers the drawn character. */
function lookOf(profile: AgentProfile): AgentLook | null {
  if (profile.avatar_image_uri || profile.emoji) return null;
  const character = agentCharacter(profile.id, profile.character);
  return { character: character.id, background: agentBackground(character, profile.color) };
}

const PERSONAL_OWNER = '__personal__';
// Task dispatch's per-agent cap (plans/todos/task-assignment-agents.md, D7):
// how many tasks assigned to this agent it works on at once. The API takes 1-5.
const DEFAULT_MAX_CONCURRENT = 2;
const MAX_CONCURRENT_CHOICES = [1, 2, 3, 4, 5] as const;

export function AgentDetailPanel({
  api,
  profile,
  catalog,
  teams,
  onReplace,
  onDelete,
  onClose,
}: {
  api: Api;
  profile: AgentProfile;
  catalog: AgentCatalog;
  /** The caller's teams: names a team agent's owner, and where it can move. */
  teams: TeamSummary[] | undefined;
  /** Hand the server's updated row back to the list, which owns the state. */
  onReplace: (profile: AgentProfile) => void;
  onDelete: (profile: AgentProfile) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(profile.name);
  const [description, setDescription] = useState(profile.description ?? '');
  const [systemPrompt, setSystemPrompt] = useState(profile.system_prompt ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const maxConcurrent = profile.max_concurrent_sessions ?? DEFAULT_MAX_CONCURRENT;

  const config = useMemo(() => toSessionConfig(profile, catalog), [profile, catalog]);

  /** Every write goes through here: one busy flag, one error surface, and the
   *  server's row is what lands in state — never an optimistic local guess. */
  const commit = async (write: () => Promise<AgentProfile>) => {
    setBusy(true);
    setError(null);
    try {
      onReplace(await write());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save.');
    } finally {
      setBusy(false);
    }
  };

  const save = (input: AgentProfileInput) =>
    commit(() => api.updateAgentProfile(profile.id, input));

  const pickLook = ({ character, background }: AgentLook) =>
    commit(async () => {
      if (profile.avatar_image_uri) await api.deleteAgentProfileAvatar(profile.id);
      return api.updateAgentProfile(profile.id, { character, color: background, emoji: null });
    });

  const router = useRouter();
  const [memoryOpen, setMemoryOpen] = useState(false);
  const { machines } = useMachines();
  const machine = machines?.find((m) => m.machine_id === profile.default_machine_id);
  const paused = !!profile.paused_at;

  const editable = profile.can_edit !== false;
  const ownerTeam = profile.team_id ? (teams?.find((t) => t.id === profile.team_id) ?? null) : null;
  // Where an editable agent can live: your own list, or a team you run.
  const ownerChoices = (teams ?? []).filter(
    (t) => canManageTeam(t.role) || t.id === profile.team_id,
  );

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
        <span className="text-xs text-muted-foreground">Agent</span>
        <div className="ml-auto flex items-center gap-1.5">
          {busy && (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" /> Saving…
            </span>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="h-7 cursor-pointer gap-1 text-xs"
            onClick={() => router.push(agentChatPath(profile))}
          >
            <MessageCircle className="size-3.5" />
            Chat
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 cursor-pointer gap-1 text-xs"
            title={paused ? undefined : 'Its schedule and tasks wait until you resume it'}
            onClick={() => void setAgentPaused(profile, !paused)}
          >
            {paused ? <CirclePlay className="size-3.5" /> : <Pause className="size-3.5" />}
            {paused ? 'Resume' : 'Pause'}
          </Button>
          {editable && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 cursor-pointer gap-1 text-xs"
              onClick={() => onDelete(profile)}
            >
              <Trash2 className="size-3.5" />
              Delete
            </Button>
          )}
          <Button variant="ghost" size="icon" className="h-8 w-8" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="custom-scrollbar flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {/* Identity. Only the avatar and the name pair up — the avatar names the
            thing, so it sits beside what it names. Every field below starts at
            the pane's left edge, Description included: indenting it under the
            avatar put it on a private margin that Configuration and
            Instructions don't share, which reads as an accident. */}
        {!editable && (
          <p className="rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
            {ownerTeam ? `${ownerTeam.name}'s agent.` : "A team's agent."} Everyone on the team
            can start sessions with it; only the team&apos;s owner and admins can change it.
          </p>
        )}
        <div className="flex items-center gap-4">
          {editable ? (
            <AvatarEditor
              principal={agentPrincipal(profile)}
              onUploadImage={(file) =>
                commit(() => api.uploadAgentProfileAvatar(profile.id, file))
              }
              onRemoveImage={() => commit(() => api.deleteAgentProfileAvatar(profile.id))}
              onSetEmoji={(emoji) => save({ emoji })}
              onClearEmoji={() => save({ emoji: null })}
              look={lookOf(profile)}
              onPickLook={pickLook}
            />
          ) : (
            <PrincipalAvatar principal={agentPrincipal(profile)} size="lg" />
          )}
          <div className="flex-1 space-y-1.5">
            <Label htmlFor={`agent-name-${profile.id}`}>Name</Label>
            <Input
              id={`agent-name-${profile.id}`}
              readOnly={!editable}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => {
                const trimmed = name.trim();
                if (trimmed && trimmed !== profile.name) void save({ name: trimmed });
                else setName(profile.name);
              }}
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`agent-desc-${profile.id}`}>Description</Label>
          <textarea
            id={`agent-desc-${profile.id}`}
            readOnly={!editable}
            rows={2}
            value={description}
            placeholder="What this agent is for"
            onChange={(e) => setDescription(e.target.value)}
            onBlur={() => {
              if (description !== (profile.description ?? '')) {
                void save({ description: description.trim() || null });
              }
            }}
            className="custom-scrollbar block field-sizing-content max-h-[calc(10lh+1rem)] min-h-[calc(2lh+1rem)] w-full resize-none rounded-md border border-border bg-background px-3 py-2 text-sm leading-relaxed outline-none focus:border-primary/60"
          />
        </div>

        <FieldGroup title="Configuration">
          {/* The editor brings its own flex-wrap row of chips; the task cap
              joins that row as one more chip. */}
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-2 py-2">
            <SessionConfigEditor
              value={config}
              catalog={catalog}
              disabled={!editable}
              onChange={(next) =>
                void save({
                  agent: next.agent,
                  config: next as unknown as Record<string, unknown>,
                })
              }
            />
            {!profile.team_id && machines && machines.length > 0 && (
              <ChipDropdown
                title="Computer for a new chat"
                disabled={!editable}
                side="bottom"
                contentClassName="w-56"
                chip={
                  <>
                    <Laptop className="size-3 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 truncate">
                      {machine ? machineDisplayName(machine) : 'Any computer'}
                    </span>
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
                        void save({ default_machine_id: option.machine_id });
                      }}
                    />
                  ))
                }
              </ChipDropdown>
            )}
            <ChipDropdown
              title="Task sessions at once"
              disabled={!editable}
              side="bottom"
              contentClassName="w-56"
              chip={
                <>
                  <Layers className="size-3 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 truncate">{maxConcurrent} at once</span>
                </>
              }
            >
              {(close) => (
                <>
                  <p className="px-3 pb-1 pt-1.5 text-[11px] text-muted-foreground">
                    Tasks it works on at the same time. The rest wait their turn.
                  </p>
                  {MAX_CONCURRENT_CHOICES.map((n) => (
                    <TickItem
                      key={n}
                      label={n === 1 ? '1 task at once' : `${n} tasks at once`}
                      isSelected={n === maxConcurrent}
                      isPending={false}
                      onClick={() => {
                        close();
                        if (n !== maxConcurrent) void save({ max_concurrent_sessions: n });
                      }}
                    />
                  ))}
                </>
              )}
            </ChipDropdown>
          </div>
        </FieldGroup>

        <div className="space-y-1.5">
          <Label htmlFor={`agent-prompt-${profile.id}`}>Instructions</Label>
          <textarea
            id={`agent-prompt-${profile.id}`}
            readOnly={!editable}
            spellCheck={false}
            value={systemPrompt}
            placeholder="Define this agent's role, expertise, working style…"
            className="custom-scrollbar h-32 w-full resize-y rounded-md border border-border bg-background px-3 py-2 text-xs leading-relaxed outline-none focus:border-primary/60"
            onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
              setSystemPrompt(e.target.value)
            }
            onBlur={() => {
              if (systemPrompt !== (profile.system_prompt ?? '')) {
                void save({ system_prompt: systemPrompt.trim() || null });
              }
            }}
          />
        </div>

        <div className="space-y-1.5">
          <Label>Memory</Label>
          <button
            type="button"
            onClick={() => setMemoryOpen(true)}
            className="flex w-full cursor-pointer items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-left text-xs transition-colors hover:bg-foreground/[0.04]"
          >
            <NotebookPen className="size-3.5 shrink-0 text-muted-foreground" />
            What it wrote down for later
            <span className="ml-auto text-muted-foreground">{memoryLines(profile)}</span>
          </button>
          <AgentMemoryDialog
            profile={profile}
            open={memoryOpen}
            onOpenChange={setMemoryOpen}
            onAsked={(sessionId) => router.push(`/dashboard/sessions/${sessionId}`)}
          />
        </div>

        {editable && ownerChoices.length > 0 && (
          <div className="space-y-1.5">
            <Label htmlFor={`agent-owner-${profile.id}`}>Owner</Label>
            <Select
              value={profile.team_id ?? PERSONAL_OWNER}
              onValueChange={(value) =>
                void save({ team_id: value === PERSONAL_OWNER ? null : value })
              }
            >
              <SelectTrigger id={`agent-owner-${profile.id}`} className="h-9 cursor-pointer text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="font-mono">
                <SelectItem value={PERSONAL_OWNER} className="cursor-pointer text-sm">
                  Only you
                </SelectItem>
                {ownerChoices.map((team) => (
                  <SelectItem key={team.id} value={team.id} className="cursor-pointer text-sm">
                    {team.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              A team&apos;s agent can be started by everyone on the team, with these instructions.
            </p>
          </div>
        )}

        <RunHistorySection api={api} agentId={profile.id} />

        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>
    </div>
  );
}
