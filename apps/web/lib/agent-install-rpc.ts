/**
 * Client for the daemon's `agent-install` and `agent-install-status` RPCs
 * (contract: `agent_install_rpc` and `agent_install_status_rpc` in
 * backend/src/vicoa/machine_daemon.py). The install runs in the daemon, so it
 * outlives the page that asked for it.
 */

import { machineHasCapability, type MachineCapabilitySource } from '@/lib/desktop-agent-scan';
import { getRpcClient } from '@/lib/ws-client';

/** The daemon routes both RPCs and has at least one build for its machine. */
export const AGENT_INSTALL_CAPABILITY = 'agent-install';

export function machineSupportsAgentInstall(machine: MachineCapabilitySource): boolean {
  return machineHasCapability(machine, AGENT_INSTALL_CAPABILITY);
}

const PHASES = ['downloading', 'verifying', 'unpacking', 'installed', 'failed'] as const;
export type AgentInstallPhase = (typeof PHASES)[number];

export interface AgentInstallProgress {
  phase: AgentInstallPhase;
  bytesDone: number;
  bytesTotal: number | null;
  /** The daemon's `error_code`, or one set here: `LOST_CONTACT`, `INTERRUPTED`, 'unknown'. */
  errorCode: string | null;
}

export const LOST_CONTACT = 'lost_contact';
export const INTERRUPTED = 'interrupted';

export interface AgentInstallStatus {
  installable: boolean;
  hasPinnedCopy: boolean;
  /** The latest since the daemon started, so null again after a restart. */
  install: AgentInstallProgress | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numberOr<T>(value: unknown, fallback: T): number | T {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function failedInstall(errorCode: string): AgentInstallProgress {
  return { phase: 'failed', bytesDone: 0, bytesTotal: null, errorCode };
}

function readProgress(raw: unknown): AgentInstallProgress | null {
  if (!isRecord(raw)) return null;
  const phase = PHASES.find((known) => known === raw.phase);
  if (!phase) return null;
  return {
    phase,
    bytesDone: numberOr(raw.bytes_done, 0),
    bytesTotal: numberOr(raw.bytes_total, null),
    errorCode: typeof raw.error_code === 'string' ? raw.error_code : null,
  };
}

export function readInstallStart(result: Record<string, unknown>): AgentInstallProgress {
  const progress = readProgress(result);
  if (progress) return progress;
  return failedInstall(typeof result.error_code === 'string' ? result.error_code : 'unknown');
}

export function readInstallStatus(
  result: Record<string, unknown>,
  agentId: string,
): AgentInstallStatus {
  const offer = isRecord(result.installable) ? result.installable[agentId] : null;
  const installs = isRecord(result.installs) ? result.installs : {};
  return {
    installable: isRecord(offer),
    hasPinnedCopy:
      isRecord(offer) && typeof offer.version === 'string' && offer.managed_version === offer.version,
    install: readProgress(installs[agentId]),
  };
}

export async function rpcAgentInstall(
  machineId: string,
  agentId: string,
): Promise<AgentInstallProgress> {
  return readInstallStart(
    await getRpcClient(machineId).callRpc(machineId, 'agent-install', { agent: agentId }),
  );
}

export async function rpcAgentInstallStatus(
  machineId: string,
  agentId: string,
): Promise<AgentInstallStatus> {
  return readInstallStatus(
    await getRpcClient(machineId).callRpc(machineId, 'agent-install-status', { agent: agentId }),
    agentId,
  );
}

const POLL_INTERVAL_MS = 1000;
/** A daemon restart or a dropped connection is back well within this. */
const LOST_CONTACT_MS = 60_000;

export interface FollowInstallDeps {
  readStatus: () => Promise<AgentInstallStatus>;
  onProgress: (progress: AgentInstallProgress) => void;
  isStopped: () => boolean;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Resolves with how the install ended, or null if `isStopped` came first. */
export async function followInstall({
  readStatus,
  onProgress,
  isStopped,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
}: FollowInstallDeps): Promise<AgentInstallProgress | null> {
  let lastAnswerAt = now();
  while (!isStopped()) {
    await wait(POLL_INTERVAL_MS);
    if (isStopped()) return null;
    let status: AgentInstallStatus;
    try {
      status = await readStatus();
    } catch {
      if (now() - lastAnswerAt > LOST_CONTACT_MS) return failedInstall(LOST_CONTACT);
      continue;
    }
    if (isStopped()) return null;
    lastAnswerAt = now();
    const { install } = status;
    if (!install) {
      return status.hasPinnedCopy
        ? { phase: 'installed', bytesDone: 0, bytesTotal: null, errorCode: null }
        : failedInstall(INTERRUPTED);
    }
    if (install.phase === 'installed' || install.phase === 'failed') return install;
    onProgress(install);
  }
  return null;
}

export function installFailureText(errorCode: string | null, agentLabel: string): string {
  switch (errorCode) {
    case 'no_space':
      return `There isn't enough free disk space for ${agentLabel}. Free some up and try again.`;
    case 'download_failed':
    case 'checksum_mismatch':
      return `The ${agentLabel} download didn't finish. Check the internet connection and try again, or install it yourself.`;
    case 'verify_failed':
      return `${agentLabel} downloaded but wouldn't start. Security software can block it. Try again, or install it yourself.`;
    case 'write_failed':
    case 'unpack_failed':
      return `Vicoa couldn't save ${agentLabel} to the disk. Try again, or install it yourself.`;
    case 'unsupported_platform':
    case 'unknown_agent':
      return `Vicoa has no ${agentLabel} build for this computer, but you can install it yourself.`;
    case LOST_CONTACT:
      return 'Vicoa lost touch with the computer during the install. Check that it is on and online, then try again.';
    default:
      return `The ${agentLabel} install stopped partway. Try again.`;
  }
}
