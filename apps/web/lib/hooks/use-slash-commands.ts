import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { getDefaultCommands, mergeCommands, type SlashCommand } from '@/lib/constants/slash-commands';
import { fetchCustomCommands, getCachedIndex, subscribeCustomCommands } from '@/lib/slash-commands-store';

interface MetadataShape {
  metadata?: Record<string, unknown> | null;
  machine_metadata?: Record<string, unknown> | null;
}

interface UseSlashCommandsOptions {
  /** Catalog id, for a session from `commandAgentId`. Empty while it isn't known. */
  agentType: string;
  /** Machine the session runs on. Without it, custom commands read the DB copy. */
  machineId?: string | null;
  /** Session's project path: the folder whose commands to list. */
  projectPath?: string | null;
  /** Machine object when the call site has one — skips a doomed RPC. */
  machine?: MetadataShape | null;
  enabled?: boolean; // Allow disabling the hook
}

interface UseSlashCommandsResult {
  commands: SlashCommand[];
  /** Read the list again; the one shown stays until the answer arrives. */
  refetch: () => void;
}

/** An agent's built-in slash commands, then its custom commands and skills from
 *  `lib/slash-commands-store`. */
export function useSlashCommands({
  agentType,
  machineId,
  projectPath,
  machine,
  enabled = true,
}: UseSlashCommandsOptions): UseSlashCommandsResult {
  const active = enabled && agentType !== '';
  const index = useSyncExternalStore(
    subscribeCustomCommands,
    () => (active ? getCachedIndex(agentType, machineId, projectPath) : undefined),
    () => undefined,
  );

  const commands = useMemo(
    () => mergeCommands(getDefaultCommands(agentType), index ? [...index.commands, ...index.skills] : []),
    [agentType, index],
  );

  const refetch = useCallback(() => {
    if (!active) return;
    fetchCustomCommands({ agentType, machineId, projectPath, machine }).catch((err: unknown) => {
      console.warn('Failed to fetch custom slash commands:', err);
    });
    // `machine` is a fresh object identity each parent render; the capability
    // it carries is stable per machine, so keying on the id is enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, agentType, machineId, projectPath]);

  useEffect(() => refetch(), [refetch]);

  return { commands, refetch };
}
