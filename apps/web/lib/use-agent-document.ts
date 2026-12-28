import { useCallback, useState } from 'react';
import useSWR, { mutate } from 'swr';

import {
  getBackendAPI,
  type AgentDocument,
  type AgentDocumentName,
  type AgentDocumentRevision,
} from '@/lib/backend-api';
import { refreshAgentProfiles } from '@/lib/use-agent-profiles';

const documentKey = (agentId: string, name: AgentDocumentName) => ['agent-document', agentId, name] as const;
const revisionsKey = (agentId: string, name: AgentDocumentName) => ['agent-document-revisions', agentId, name] as const;

/** Someone changed it: `document` is the new state when the caller has it. */
export function agentDocumentChanged(agentId: string, name: AgentDocumentName, document?: AgentDocument): void {
  if (document) void mutate(documentKey(agentId, name), document, { revalidate: false });
  else void mutate(documentKey(agentId, name));
  void mutate(revisionsKey(agentId, name));
  refreshAgentProfiles();
}

export function useAgentDocument(
  agentId: string,
  name: AgentDocumentName,
): {
  document: AgentDocument | undefined;
  error: unknown;
  reload: () => Promise<void>;
} {
  const { data, error, mutate: reload } = useSWR<AgentDocument>(documentKey(agentId, name), () =>
    getBackendAPI(true).getAgentDocument(agentId, name),
  );
  return {
    document: data,
    error: data ? undefined : error,
    reload: async () => {
      await reload();
    },
  };
}

export function useAgentDocumentRevisions(
  agentId: string,
  name: AgentDocumentName,
): AgentDocumentRevision[] | undefined {
  const { data } = useSWR<AgentDocumentRevision[]>(revisionsKey(agentId, name), () =>
    getBackendAPI(true).listAgentDocumentRevisions(agentId, name),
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

export function useAgentDocumentDraft(
  agentId: string,
  name: AgentDocumentName,
): {
  draft: Draft | null;
  edit: (content: string, from: AgentDocument) => void;
  discard: () => void;
} {
  const key = `${agentId}:${name}`;
  const [draft, setDraft] = useState(() => drafts.get(key) ?? null);
  const edit = useCallback(
    (content: string, from: AgentDocument) => {
      const base = drafts.get(key)?.baseRevision ?? from.revision;
      const next = content === from.content && base === from.revision ? null : { content, baseRevision: base };
      if (next) drafts.set(key, next);
      else drafts.delete(key);
      setDraft(next);
    },
    [key],
  );
  const discard = useCallback(() => {
    drafts.delete(key);
    setDraft(null);
  }, [key]);
  return { draft, edit, discard };
}
