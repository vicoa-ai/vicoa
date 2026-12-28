import { useCallback, useState } from 'react';
import useSWR, { mutate } from 'swr';

import { getBackendAPI, type AgentMemory, type AgentMemoryRevision } from '@/lib/backend-api';
import { refreshAgentProfiles } from '@/lib/use-agent-profiles';

const memoryKey = (agentId: string) => ['agent-memory', agentId] as const;
const revisionsKey = (agentId: string) => ['agent-memory-revisions', agentId] as const;

/** Someone changed it: `memory` is the new state when the caller has it. */
export function agentMemoryChanged(agentId: string, memory?: AgentMemory): void {
  if (memory) void mutate(memoryKey(agentId), memory, { revalidate: false });
  else void mutate(memoryKey(agentId));
  void mutate(revisionsKey(agentId));
  refreshAgentProfiles();
}

export function useAgentMemory(agentId: string): {
  memory: AgentMemory | undefined;
  error: unknown;
  reload: () => Promise<void>;
} {
  const { data, error, mutate: reload } = useSWR<AgentMemory>(memoryKey(agentId), () =>
    getBackendAPI(true).getAgentMemory(agentId),
  );
  return {
    memory: data,
    error: data ? undefined : error,
    reload: async () => {
      await reload();
    },
  };
}

export function useAgentMemoryRevisions(agentId: string): AgentMemoryRevision[] | undefined {
  const { data } = useSWR<AgentMemoryRevision[]>(revisionsKey(agentId), () =>
    getBackendAPI(true).listAgentMemoryRevisions(agentId),
  );
  return data;
}

interface Draft {
  content: string;
  /** What it was edited from: the server keeps what was added since. */
  baseRevision: number;
}

/** Kept while the app runs: a tab that isn't in front is not on the page. */
const drafts = new Map<string, Draft>();

export function useAgentMemoryDraft(agentId: string): {
  draft: Draft | null;
  edit: (content: string, from: AgentMemory) => void;
  discard: () => void;
} {
  const [draft, setDraft] = useState(() => drafts.get(agentId) ?? null);
  const edit = useCallback(
    (content: string, from: AgentMemory) => {
      const base = drafts.get(agentId)?.baseRevision ?? from.revision;
      const next = content === from.content && base === from.revision ? null : { content, baseRevision: base };
      if (next) drafts.set(agentId, next);
      else drafts.delete(agentId);
      setDraft(next);
    },
    [agentId],
  );
  const discard = useCallback(() => {
    drafts.delete(agentId);
    setDraft(null);
  }, [agentId]);
  return { draft, edit, discard };
}
