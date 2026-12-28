import { useEffect, useMemo, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { Pencil, Plus } from 'lucide-react';

import type { DocumentLineActions } from '@/components/dashboard/agent-lines';
import type { SessionExtraAction } from '@/components/dashboard/session-actions-menu';
import { agentLineOf, asUndone } from '@/lib/agent-chat-messages';
import { agentNewChatPath } from '@/lib/agent-chat-paths';
import {
  getBackendAPI,
  refusalReason,
  type AgentInstanceDetail,
  type AgentProfile,
} from '@/lib/backend-api';
import { getMessageStore } from '@/lib/message-store';
import { toast } from '@/lib/toast';
import { agentDocumentChanged } from '@/lib/use-agent-document';
import { useAgentOfChat, useAgentProfiles } from '@/lib/use-agent-profiles';
import type { AgentTabView } from '@/lib/workspace/layout';

/** What the chat view does differently for a session that runs as one of the
 *  viewer's agents, and for that agent's standing chat. */
export function useAgentChat({
  instance,
  isOwner,
  onShowAgent,
}: {
  instance: AgentInstanceDetail | null;
  isOwner: boolean;
  onShowAgent?: (agentProfileId: string, view?: AgentTabView) => void;
}): {
  /** Set when this session is the agent's standing chat. */
  chatOf: AgentProfile | null;
  menuActions: SessionExtraAction[];
  /** Set for that chat: puts a new one in its place. */
  startNewChat: (() => void) | null;
  documentActions: DocumentLineActions | undefined;
} {
  const { byId } = useAgentProfiles();
  const chatOf = useAgentOfChat(isOwner ? instance?.id : null);
  const runsAs = isOwner ? (byId.get(instance?.agent_profile_id ?? '') ?? null) : null;
  const router = useRouter();

  const latestInstance = useRef(instance);
  latestInstance.current = instance;
  const chatAgentId = chatOf?.id ?? null;
  const startNewChat = useMemo(
    () => (chatAgentId ? () => router.push(agentNewChatPath({ id: chatAgentId })) : null),
    [chatAgentId, router],
  );
  const menuActions = useMemo<SessionExtraAction[]>(() => {
    if (!chatAgentId || !startNewChat) return [];
    return [
      { label: 'Edit agent', icon: Pencil, onClick: () => onShowAgent?.(chatAgentId) },
      { label: 'Start a new chat', icon: Plus, onClick: startNewChat },
    ];
  }, [chatAgentId, startNewChat, onShowAgent]);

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
          const session = latestInstance.current;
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
    () => instance?.messages.findLast((message) => agentLineOf(message) !== null)?.id ?? null,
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

  return { chatOf, menuActions, startNewChat, documentActions };
}
