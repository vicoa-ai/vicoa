import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pencil, RotateCcw } from 'lucide-react';

import type { FreshStart } from '@/components/chat-usage-indicator';
import type { DocumentLineActions } from '@/components/dashboard/agent-lines';
import type { SessionExtraAction } from '@/components/dashboard/session-actions-menu';
import { startChatFresh } from '@/lib/agent-chat';
import { agentLineOf, asUndone } from '@/lib/agent-chat-messages';
import {
  getBackendAPI,
  refusalReason,
  type AgentInstanceDetail,
  type AgentProfile,
} from '@/lib/backend-api';
import { getMessageStore } from '@/lib/message-store';
import { resumeBlockedShortLabel, type ResumeBlockedReason } from '@/lib/session-resume';
import { toast } from '@/lib/toast';
import { agentDocumentChanged } from '@/lib/use-agent-document';
import { useAgentOfChat, useAgentProfiles } from '@/lib/use-agent-profiles';
import type { AgentTabView } from '@/lib/workspace/layout';

/** What the chat view does differently for a session that runs as one of the
 *  viewer's agents, and for that agent's standing chat. */
export function useAgentChat({
  instance,
  isOwner,
  working,
  resumeBlocked,
  onShowAgent,
  reload,
}: {
  instance: AgentInstanceDetail | null;
  isOwner: boolean;
  working: boolean;
  resumeBlocked: ResumeBlockedReason | null;
  onShowAgent?: (agentProfileId: string, view?: AgentTabView) => void;
  reload: () => Promise<unknown>;
}): {
  /** Set when this session is the agent's standing chat. */
  chatOf: AgentProfile | null;
  menuActions: SessionExtraAction[];
  fresh: FreshStart | null;
  documentActions: DocumentLineActions | undefined;
} {
  const { byId } = useAgentProfiles();
  const chatOf = useAgentOfChat(isOwner ? instance?.id : null);
  const runsAs = isOwner ? (byId.get(instance?.agent_profile_id ?? '') ?? null) : null;
  const [startingFresh, setStartingFresh] = useState(false);

  const latest = useRef({ instance, reload });
  latest.current = { instance, reload };
  const start = useCallback(async () => {
    if (!latest.current.instance) return;
    setStartingFresh(true);
    if (await startChatFresh(latest.current.instance)) await latest.current.reload();
    setStartingFresh(false);
  }, []);
  const blocked = startingFresh
    ? 'Starting'
    : working
      ? 'Working right now'
      : resumeBlocked && resumeBlocked !== 'already-running'
        ? resumeBlockedShortLabel(resumeBlocked)
        : null;
  const isChat = chatOf !== null;
  const fresh = useMemo(
    () => (isChat ? { start: () => void start(), blocked } : null),
    [isChat, start, blocked],
  );

  const menuActions = useMemo<SessionExtraAction[]>(() => {
    if (!chatOf || !fresh) return [];
    return [
      { label: 'Edit agent', icon: Pencil, onClick: () => onShowAgent?.(chatOf.id) },
      { label: 'Start fresh', icon: RotateCcw, blocked: fresh.blocked, onClick: fresh.start },
    ];
  }, [chatOf, fresh, onShowAgent]);

  const agentId = runsAs?.id ?? null;
  const canRewrite = runsAs?.can_edit !== false;
  const documentActions = useMemo<DocumentLineActions | undefined>(() => {
    if (!agentId) return undefined;
    return {
      show: (document) => onShowAgent?.(agentId, document),
      canUndo: (document) => document === 'memory' || canRewrite,
      undo: async (messageId, { document, revision }) => {
        try {
          const undone = await getBackendAPI(true).undoAgentDocumentChange(agentId, document, revision);
          agentDocumentChanged(agentId, document, undone);
          const session = latest.current.instance;
          const message = session?.messages.find(({ id }) => id === messageId);
          if (session && message) {
            getMessageStore().patchMetadata(session.id, messageId, asUndone(message.message_metadata, document));
          }
        } catch (err) {
          console.error('Failed to undo a change:', err);
          toast.error("Couldn't undo that", { description: refusalReason(err) });
        }
      },
    };
  }, [agentId, canRewrite, onShowAgent]);

  const lastChange = useMemo(
    () => instance?.messages.findLast((message) => agentLineOf(message)?.kind === 'document')?.id ?? null,
    [instance?.messages],
  );
  const seen = useRef<{ sessionId: string; change: string | null } | null>(null);
  const sessionId = instance?.id ?? null;
  useEffect(() => {
    if (!sessionId || !agentId) return;
    const before = seen.current;
    seen.current = { sessionId, change: lastChange };
    if (before?.sessionId !== sessionId || before.change === lastChange) return;
    agentDocumentChanged(agentId, 'memory');
    agentDocumentChanged(agentId, 'instructions');
  }, [sessionId, agentId, lastChange]);

  return { chatOf, menuActions, fresh, documentActions };
}
