'use client';

import type { ReactNode } from 'react';
import { Archive, X } from 'lucide-react';

import { useArchiveSession } from '@/components/dashboard/archive-session';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { useMessageStoreEntry } from '@/lib/hooks/use-message-store-entry';
import { useSessionOperations } from '@/lib/hooks/use-session-operations';

/**
 * A chat tab's right-click menu. Closing the tab only takes the chat off
 * screen; Archive puts the session away, and with it the tab, without
 * bringing the chat to the front first. Archive asks as the sidebar row's
 * does: no confirmation, only the question about a task still under way.
 */
export function ChatTabMenu({
  instanceId,
  onClose,
  children,
}: {
  instanceId: string;
  onClose: () => void;
  /** The tab: a single element that takes a ref and the menu's handlers. */
  children: ReactNode;
}) {
  const entry = useMessageStoreEntry(instanceId);
  const { recentInstances } = useAgentDashboard();
  const listed = recentInstances.find((r) => r.id === instanceId) ?? null;
  const loaded = entry?.instance ?? null;
  const row = listed ?? loaded;
  const status = row?.status ?? null;
  // Someone else's session is theirs to archive.
  const foreign = !!listed?.owner || loaded?.is_owner === false;
  const canArchive = !!row && !foreign && status !== 'COMPLETED' && status !== 'DELETED';
  const taskId = row?.task_id ?? null;

  const { markAsComplete } = useSessionOperations();
  const { requestArchive, archiveDialog } = useArchiveSession(markAsComplete);

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
        <ContextMenuContent className="font-mono">
          <ContextMenuItem className="text-xs" onSelect={onClose}>
            <X className="h-3 w-3" />
            Close tab
          </ContextMenuItem>
          {canArchive && (
            <ContextMenuItem
              className="text-xs"
              onSelect={() => void requestArchive({ id: instanceId, task_id: taskId })}
            >
              <Archive className="h-3 w-3" />
              Archive
            </ContextMenuItem>
          )}
        </ContextMenuContent>
      </ContextMenu>
      {archiveDialog}
    </>
  );
}
