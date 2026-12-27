import { useState, useRef, useCallback } from 'react';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { toast } from '@/lib/toast';
import { applyStandingAnswerToTasks } from '@/lib/archive-task';
import { refusalReason, type ArchivedSession } from '@/lib/backend-api';
import { forgetSession } from '@/lib/session-cache';
import { announceSessionGone } from '@/lib/workspace/session-signals';

export function useSessionOperations() {
  const { api, refreshData, updateInstanceStatus, removeInstance } = useAgentDashboard();

  const renameSession = useCallback(async (sessionId: string, newName: string) => {
    if (!api) {
      toast.error("Couldn't rename session");
      return;
    }

    try {
      await api.updateAgentInstance(sessionId, { name: newName });
      await refreshData();
    } catch (error) {
      console.error('Failed to rename session:', error);
      toast.error("Couldn't rename session");
    }
  }, [api, refreshData]);

  // A workspace showing the session closes its tab (announceSessionGone), and
  // the URL moves to the chat that takes its place.
  const deleteSession = useCallback(async (sessionId: string) => {
    if (!api) {
      toast.error("Couldn't delete session");
      return;
    }

    try {
      await api.deleteAgentInstance(sessionId);
      forgetSession(sessionId);
      removeInstance(sessionId);
      announceSessionGone(sessionId);
      await refreshData();
    } catch (error) {
      console.error('Failed to delete session:', error);
      toast.error("Couldn't delete session");
    }
  }, [api, refreshData, removeInstance]);

  const closeArchived = useCallback((sessionId: string) => {
    updateInstanceStatus(sessionId, 'COMPLETED');
    announceSessionGone(sessionId);
  }, [updateInstanceStatus]);

  // Sessions archived together: applies the standing answer (Settings → Tasks)
  // to their tasks. A task it could not update is a toast, since the sessions
  // did archive.
  const settleArchived = useCallback(async (sessions: readonly ArchivedSession[]) => {
    if (!api) return;
    for (const s of sessions) closeArchived(s.id);
    const failed = await applyStandingAnswerToTasks(api, sessions);
    if (failed.length > 0) {
      toast.error(failed.length === 1 ? "Couldn't update the task" : "Couldn't update the tasks");
    }
  }, [api, closeArchived]);

  // The session menus call this Archive, so the failure says so. Resolves to
  // whether it worked, so a caller moves the session's task only after it.
  // `onAlsoArchived` runs for each session it started: those go with it.
  const markAsComplete = useCallback(async (
    sessionId: string,
    onAlsoArchived?: (sessionId: string) => void,
  ): Promise<boolean> => {
    if (!api) {
      toast.error("Couldn't archive session");
      return false;
    }

    try {
      const { archived_below: below = [] } = await api.updateAgentStatus(sessionId, { status: 'COMPLETED' });
      closeArchived(sessionId);
      for (const { id } of below) onAlsoArchived?.(id);
      await settleArchived(below);
      await refreshData();
      return true;
    } catch (error) {
      console.error('Failed to mark session as completed:', error);
      toast.error("Couldn't archive session", { description: refusalReason(error) });
      return false;
    }
  }, [api, refreshData, closeArchived, settleArchived]);

  /** Archive several sessions at once — one round-trip for the lot, not one
   *  per session — and let the caller decide when to refresh. Resolves to the
   *  ids of all it archived, the ones they started included. Rejects on the
   *  first failure (no toast), for flows that surface errors in their own UI. */
  const archiveSessions = useCallback(async (sessions: readonly ArchivedSession[]): Promise<string[]> => {
    if (!api) throw new Error('API not initialized');
    const updated = await Promise.all(
      sessions.map((s) => api.updateAgentStatus(s.id, { status: 'COMPLETED' })),
    );
    const below = updated.flatMap(({ archived_below = [] }) => archived_below);
    const archived = new Map([...sessions, ...below].map((s) => [s.id, s] as const));
    await settleArchived([...archived.values()]);
    return [...archived.keys()];
  }, [api, settleArchived]);

  const stopAllWork = useCallback(async (sessionId: string): Promise<void> => {
    if (!api) {
      toast.error("Couldn't stop all work");
      return;
    }
    try {
      await api.stopAllWork(sessionId);
    } catch (error) {
      console.error('Failed to stop all work:', error);
      toast.error("Couldn't stop all work", { description: refusalReason(error) });
    }
  }, [api]);

  const markAsUnread = useCallback(async (sessionId: string) => {
    if (!api) {
      toast.error("Couldn't mark session as unread");
      return;
    }

    try {
      await api.updateAgentStatus(sessionId, { status: 'AWAITING_INPUT' });
      await refreshData();
    } catch (error) {
      console.error('Failed to mark session as unread:', error);
      toast.error("Couldn't mark session as unread");
    }
  }, [api, refreshData]);

  const togglePin = useCallback(async (sessionId: string, pinned: boolean): Promise<boolean> => {
    if (!api) {
      return false;
    }
    try {
      await api.updateAgentInstance(sessionId, { pinned });
      return true;
    } catch (error) {
      console.error('Failed to toggle pin:', error);
      // Reported here so every Pin (session header, sidebar row) says so; the
      // boolean is for callers that rolled back an optimistic update.
      toast.error(pinned ? "Couldn't pin session" : "Couldn't unpin session");
      return false;
    }
  }, [api]);

  return {
    renameSession,
    deleteSession,
    markAsComplete,
    archiveSessions,
    settleArchived,
    stopAllWork,
    markAsUnread,
    togglePin,
  };
}

export function useCopyToClipboard(timeout = 2000) {
  const [copied, setCopied] = useState<string | null>(null);
  const timeoutRef = useRef<NodeJS.Timeout | null>(null);

  const copy = useCallback(async (text: string, id?: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id || text);
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
      timeoutRef.current = setTimeout(() => {
        setCopied(null);
      }, timeout);
    } catch (err) {
      console.error('Failed to copy to clipboard:', err);
    }
  }, [timeout]);

  return { copied, copy };
}
