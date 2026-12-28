'use client';

/**
 * /dashboard/agents: every saved agent, yours and your teams'. A row opens the
 * agent's chat with the agent beside it, which is where it is set up.
 *
 * A *session* is a different object and lives under a different prefix:
 * `/dashboard/sessions/[instanceId]`, mirroring the backend, where an agent is
 * `/api/v1/agents/<id>` and a session is `/api/v1/agent-instances/<id>`. Those
 * session routes used to sit under `/dashboard/agents/`; the old URLs are kept
 * alive by redirects in `next.config.ts`.
 *
 * Agents are yours or a team's (§3.6): every member can run a team's agents,
 * its owner and admins create and edit them, so "New agent" offers the teams
 * the caller administers.
 */

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import useSWR from 'swr';
import { Bot, ChevronDown, Loader2, Plus } from 'lucide-react';

import { DeleteAgentDialog } from '@/components/dashboard/delete-agent-dialog';
import { LoadError } from '@/components/dashboard/load-error';
import { NewAgentDialog } from '@/components/dashboard/new-agent-dialog';
import { PageHeaderLead } from '@/components/dashboard/page-header-lead';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import {
  AGENT_CATALOG_FALLBACK,
  type AgentCatalog,
} from '@/lib/agent-catalog';
import { agentChatPath, agentSettingsPath } from '@/lib/agent-chat-paths';
import { deleteAgent } from '@/lib/agent-delete';
import { DRAG_REGION, NO_DRAG } from '@/lib/app-region';
import type { AgentProfile, TeamSummary } from '@/lib/backend-api';
import { useRetryingLoad } from '@/lib/hooks/use-retrying-load';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { isDesktopLocal } from '@/lib/runtime-config';
import { canManageTeam } from '@/lib/team-settings';
import { loadAgentProfiles, useAgentProfiles } from '@/lib/use-agent-profiles';
import { TEAMS_KEY } from '@/lib/use-team-invitations';
import { AgentList } from './components/agent-list';

export default function AgentsPage() {
  // useSearchParams needs a Suspense boundary for prerender (same pattern as
  // the automation and new-session pages).
  return (
    <Suspense fallback={null}>
      <AgentsPageInner />
    </Suspense>
  );
}

function AgentsPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { api } = useAgentDashboard();

  const { profiles, loaded } = useAgentProfiles();
  const [catalog, setCatalog] = useState<AgentCatalog>(AGENT_CATALOG_FALLBACK);
  /** Whose agent the dialog makes: a team id, or null for the user's own. */
  const [creatingFor, setCreatingFor] = useState<{ teamId: string | null } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AgentProfile | null>(null);
  const { data: teams } = useSWR<TeamSummary[]>(
    api && !isDesktopLocal() ? TEAMS_KEY : null,
    () => api!.listTeams(),
    { shouldRetryOnError: false },
  );
  // Teams whose list the caller may add to (owner/admin).
  const adminTeams = useMemo(() => (teams ?? []).filter((t) => canManageTeam(t.role)), [teams]);

  const load = useCallback(async () => {
    if (!api) return;
    await loadAgentProfiles();
  }, [api]);
  const { failure: loadFailure, retry: retryLoad } = useRetryingLoad(load);

  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    api
      .getAgentCatalog()
      .then((fresh) => !cancelled && setCatalog(fresh))
      .catch(() => {
        /* the baked-in fallback is already in state */
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  // `?agent=<id>` was an agent's own link.
  const linkedId = searchParams?.get('agent');
  const linked = useMemo(() => profiles.find(({ id }) => id === linkedId), [profiles, linkedId]);
  useEffect(() => {
    if (linked) router.replace(agentSettingsPath(linked));
  }, [linked, router]);

  return (
    <main className="flex h-full overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col">
        {/* On desktop this header is the window titlebar: a drag region with the
            controls opting back out via NO_DRAG (and `PageHeaderLead` leaving
            room for the window's corner). */}
        <div
          style={DRAG_REGION}
          className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4"
        >
          <PageHeaderLead className="-ml-2" />
          <Bot className="hidden h-4 w-4 shrink-0 text-muted-foreground sm:block" />
          <h1 className="shrink-0 text-sm font-medium">Agents</h1>
          <div style={NO_DRAG} className="ml-auto flex items-center gap-2">
            {adminTeams.length > 0 ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" className="h-7 gap-1 text-xs" disabled={!api}>
                    <Plus className="size-3.5" />
                    New agent
                    <ChevronDown className="size-3" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56 font-mono">
                  <DropdownMenuItem
                    className="cursor-pointer text-xs"
                    onSelect={() => setCreatingFor({ teamId: null })}
                  >
                    For yourself
                  </DropdownMenuItem>
                  {adminTeams.map((team) => (
                    <DropdownMenuItem
                      key={team.id}
                      className="cursor-pointer gap-2 text-xs"
                      onSelect={() => setCreatingFor({ teamId: team.id })}
                    >
                      <PrincipalAvatar
                        principal={{
                          type: 'team',
                          id: team.id,
                          name: team.name,
                          avatarImageUri: team.avatar_image_uri,
                          updatedAt: team.updated_at,
                        }}
                        size="xs"
                      />
                      <span className="truncate">For {team.name}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <Button
                size="sm"
                className="h-7 gap-1 text-xs"
                onClick={() => setCreatingFor({ teamId: null })}
                disabled={!api}
              >
                <Plus className="size-3.5" />
                New agent
              </Button>
            )}
          </div>
        </div>

        {!loaded && loadFailure ? (
          <LoadError title="Couldn't load your agents" failure={loadFailure} onRetry={retryLoad} />
        ) : !loaded ? (
          <div className="flex flex-1 items-center justify-center text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        ) : profiles.length === 0 ? (
          <EmptyState onCreate={() => setCreatingFor({ teamId: null })} disabled={!api} />
        ) : (
          <AgentList
            profiles={profiles}
            teams={teams}
            catalog={catalog}
            onOpen={(profile) => router.push(agentSettingsPath(profile))}
            onDelete={setDeleteTarget}
          />
        )}
      </div>

      <NewAgentDialog
        open={creatingFor !== null}
        onOpenChange={(open) => {
          if (!open) setCreatingFor(null);
        }}
        teamId={creatingFor?.teamId}
        onCreated={(profile) => router.push(agentChatPath(profile))}
      />

      <DeleteAgentDialog
        profile={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={(profile) => void deleteAgent(profile)}
      />
    </main>
  );
}

function EmptyState({ onCreate, disabled }: { onCreate: () => void; disabled: boolean }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
      <Bot className="size-8 text-muted-foreground/50" />
      <h2 className="mt-4 text-sm font-medium">No agents yet</h2>
      <p className="mt-1 max-w-sm text-xs text-muted-foreground">
        An agent has a name, instructions and a memory of its own. Talk to it, give
        it tasks, or have it work on a schedule.
      </p>
      <Button size="sm" className="mt-4 gap-1 text-xs" onClick={onCreate} disabled={disabled}>
        <Plus className="size-3.5" />
        New agent
      </Button>
    </div>
  );
}
