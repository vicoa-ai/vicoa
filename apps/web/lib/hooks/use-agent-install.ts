'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  failedInstall,
  followInstall,
  LOST_CONTACT,
  machineSupportsAgentInstall,
  rpcAgentInstall,
  rpcAgentInstallStatus,
  type AgentInstallProgress,
  type AgentInstallStatus,
} from '@/lib/agent-install-rpc';
import type { MachineSummary } from '@/lib/backend-api';
import { trackAgentInstallFinished, trackAgentInstallStarted } from '@/lib/desktop-telemetry';

export type AgentInstallState =
  | { kind: 'unavailable' }
  | { kind: 'offered' }
  | { kind: 'installing'; progress: AgentInstallProgress }
  | { kind: 'installed' }
  | { kind: 'failed'; errorCode: string | null };

const UNAVAILABLE: AgentInstallState = { kind: 'unavailable' };
const STARTING: AgentInstallProgress = {
  phase: 'downloading',
  bytesDone: 0,
  bytesTotal: null,
  errorCode: null,
};

/**
 * Also picks up an install already running, started before the user left and
 * came back. `machine` is null when there is nothing to ask: it is offline, or
 * the agent has no Install button.
 */
export function useAgentInstall(
  machine: MachineSummary | null,
  agentId: string,
  onInstalled: () => void,
): { state: AgentInstallState; install: () => void } {
  const [state, setState] = useState<AgentInstallState>(UNAVAILABLE);
  const machineId = machine && machineSupportsAgentInstall(machine) ? machine.machine_id : null;

  const onInstalledRef = useRef(onInstalled);
  useEffect(() => {
    onInstalledRef.current = onInstalled;
  }, [onInstalled]);

  const shownRef = useRef<AbortSignal | null>(null);

  const showResult = useCallback((shown: AbortSignal, result: AgentInstallProgress) => {
    if (shown.aborted) return;
    if (result.phase === 'installed') {
      setState({ kind: 'installed' });
      onInstalledRef.current();
    } else {
      setState({ kind: 'failed', errorCode: result.errorCode });
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const shown = controller.signal;
    shownRef.current = shown;
    setState(UNAVAILABLE);
    if (!machineId) return;

    const look = async () => {
      let status: AgentInstallStatus;
      try {
        status = await rpcAgentInstallStatus(machineId, agentId);
      } catch {
        return; // The manual steps stay on screen, which work without the daemon.
      }
      if (shown.aborted) return;
      const running = status.install;
      if (running && running.phase !== 'installed' && running.phase !== 'failed') {
        setState({ kind: 'installing', progress: running });
        const result = await followInstall({
          readStatus: () => rpcAgentInstallStatus(machineId, agentId),
          onProgress: (progress) => setState({ kind: 'installing', progress }),
          isStopped: () => shown.aborted,
        });
        if (result) showResult(shown, result);
      } else if (status.installable) {
        setState({ kind: 'offered' });
      }
    };
    void look();
    return () => controller.abort();
  }, [machineId, agentId, showResult]);

  const install = useCallback(() => {
    const shown = shownRef.current;
    if (!machineId || !shown || shown.aborted) return;
    trackAgentInstallStarted(agentId);
    const showProgress = (progress: AgentInstallProgress) => {
      if (!shown.aborted) setState({ kind: 'installing', progress });
    };
    showProgress(STARTING);

    const run = async (): Promise<AgentInstallProgress | null> => {
      let started: AgentInstallProgress;
      try {
        started = await rpcAgentInstall(machineId, agentId);
      } catch {
        return failedInstall(LOST_CONTACT);
      }
      if (started.phase === 'installed' || started.phase === 'failed') return started;
      showProgress(started);
      return followInstall({
        readStatus: () => rpcAgentInstallStatus(machineId, agentId),
        onProgress: showProgress,
        // Never stopped, or `agent_install_finished` is lost: the new-session page
        // drops this row once the machine reports the agent, before the last poll.
        isStopped: () => false,
      });
    };
    void run().then((result) => {
      if (!result) return;
      trackAgentInstallFinished(
        agentId,
        result.phase === 'installed' ? 'installed' : 'failed',
        result.errorCode,
      );
      showResult(shown, result);
    });
  }, [machineId, agentId, showResult]);

  return { state, install };
}
