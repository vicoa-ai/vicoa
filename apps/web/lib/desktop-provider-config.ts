/**
 * The `provider-*`, `agent-status` and `agent-update` daemon RPCs behind
 * Settings → Providers.
 *
 * A provider is machine-local — an entry in that machine's
 * `~/.vicoa/config.json` — so every call is routed to one machine, the way
 * `scan-agents` is. The daemon advertises `provider-config` in its
 * capabilities when these RPCs are routable (old daemons don't). Mirrors
 * lib/desktop-agent-scan.ts; see backend `vicoa/rpc/provider_ops.py` for the
 * shapes.
 */

import { getRpcClient, RpcError } from '@/lib/ws-client';
import type { MachineSummary } from '@/lib/backend-api';
import type { AcpCatalogEntry } from '@/lib/agent-catalog';

export type { AcpCatalogEntry };

export const PROVIDER_CONFIG_CAPABILITY = 'provider-config';

type MachineLike =
  | (Pick<MachineSummary, 'metadata'> & { machine_metadata?: Record<string, unknown> | null })
  | null
  | undefined;

function metadataOf(machine: MachineLike): Record<string, unknown> | null {
  if (!machine) return null;
  const metadata = machine.metadata ?? machine.machine_metadata;
  return metadata && typeof metadata === 'object' ? (metadata as Record<string, unknown>) : null;
}

export function machineSupportsProviderConfig(machine: MachineLike): boolean {
  const caps = metadataOf(machine)?.capabilities;
  return Array.isArray(caps) && caps.some((c) => String(c) === PROVIDER_CONFIG_CAPABILITY);
}

/** The daemon routes `agent-status` and `agent-update`, and `provider-probe` takes `background`. */
export const AGENT_STATUS_CAPABILITY = 'agent-status';

export function machineSupportsAgentStatus(machine: MachineLike): boolean {
  const caps = metadataOf(machine)?.capabilities;
  return Array.isArray(caps) && caps.some((c) => String(c) === AGENT_STATUS_CAPABILITY);
}

/**
 * Display names the daemon publishes beside `available_agents`, for ids no
 * client catalog can know (a provider from the machine's own config).
 */
export function readAgentLabels(machine: MachineLike): Record<string, string> {
  const raw = metadataOf(machine)?.agent_labels;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string' && value) out[id] = value;
  }
  return out;
}

export interface ProviderRow {
  id: string;
  label: string;
  source: 'builtin' | 'config';
  enabled: boolean;
  installed: boolean;
  binary: string | null;
  command: string[];
  install_hint: string;
}

export interface ProviderProbeResult {
  id: string;
  label: string;
  ok: boolean;
  stage: 'binary' | 'spawn' | 'initialize' | 'session_new' | 'ok';
  installed: boolean;
  command: string[];
  binary?: string;
  error?: string;
  stderr?: string[];
  elapsed_ms?: number;
  protocol_version?: number | string;
  agent?: { name?: string; title?: string; version?: string };
  auth_methods?: string[];
  models?: { id: string; label: string }[];
  modes?: { id: string; label: string }[];
  auth_required?: boolean;
  /** What to run in a terminal to sign in, when the agent names a command. */
  auth_command?: string;
  /** What the agent said about it, when that is more than "authentication required". */
  auth_message?: string;
}

export interface ProviderCheck
  extends Partial<
    Pick<
      ProviderProbeResult,
      'ok' | 'stage' | 'error' | 'stderr' | 'auth_required' | 'auth_command' | 'auth_message'
    >
  > {
  running?: boolean;
  version?: string;
}

/** What `agent-status` says about one agent; a key without an answer is left out. */
export interface AgentStatus {
  version?: string | null;
  /** An expired sign-in still counts as one. */
  signed_in?: boolean;
  /** A newer release that `agent-update` can install. */
  latest?: string;
  /** The last update started from Vicoa. */
  update?: { phase: 'running' | 'done' | 'failed'; output: string; error?: string };
  check?: ProviderCheck;
}

/** `provider-probe` answers "unknown provider" for every other built-in. */
export const ACP_BUILTIN_AGENTS = new Set(['cursor', 'gemini', 'copilot', 'kimi', 'hermes']);

export function canProbeProvider(provider: Pick<ProviderRow, 'id' | 'source'>): boolean {
  return provider.source === 'config' || ACP_BUILTIN_AGENTS.has(provider.id);
}

/** Daemon handlers report failure as a successful rpc-result carrying `error`. */
function unwrap<T>(result: Record<string, unknown>): T {
  if (typeof result.error === 'string') throw new RpcError(result.error);
  return result as unknown as T;
}

/** The daemon refuses in sentences; the connection fails in codes (`timeout`, `no_handler`). */
export function machineFailureReason(err: unknown): string {
  if (err instanceof RpcError && err.code.includes(' ')) return err.code;
  return "The machine didn't answer.";
}

export async function rpcProviderList(machineId: string): Promise<ProviderRow[]> {
  const result = await getRpcClient(machineId).callRpc(machineId, 'provider-list', {});
  const parsed = unwrap<{ providers?: ProviderRow[] }>(result);
  return Array.isArray(parsed.providers) ? parsed.providers : [];
}

export interface ProviderMutationResult {
  available_agents?: Record<string, boolean>;
}

/**
 * Write a catalog entry (or any `{id, label, command, env?}`) into the
 * machine's config. Returns the row plus the machine's fresh
 * `available_agents`, which the daemon has already pushed to the cloud row.
 */
export async function rpcProviderAdd(
  machineId: string,
  entry: AcpCatalogEntry | { id: string; label: string; command: string[]; env?: Record<string, string> },
): Promise<ProviderRow & ProviderMutationResult> {
  const result = await getRpcClient(machineId).callRpc(machineId, 'provider-add', { entry });
  return unwrap<ProviderRow & ProviderMutationResult>(result);
}

export async function rpcProviderRemove(
  machineId: string,
  providerId: string,
): Promise<ProviderMutationResult> {
  const result = await getRpcClient(machineId).callRpc(machineId, 'provider-remove', {
    provider_id: providerId,
  });
  return unwrap<ProviderMutationResult>(result);
}

/**
 * Spawn the provider once and run the session handshake. Slow (an agent's
 * cold start) — only on an explicit click. A probe that *fails* still
 * resolves: the failure is the answer, carried in `ok`/`stage`/`error`.
 */
export async function rpcProviderProbe(
  machineId: string,
  providerId: string,
): Promise<ProviderProbeResult> {
  const result = await getRpcClient(machineId).callRpc(machineId, 'provider-probe', {
    provider_id: providerId,
  });
  if (typeof result.error === 'string' && typeof result.stage !== 'string') {
    throw new RpcError(result.error);
  }
  return result as unknown as ProviderProbeResult;
}

/**
 * Start the same check without waiting for it: an agent that downloads on first
 * use can take longer than one RPC may. `rpcAgentStatus` follows it.
 */
export async function rpcStartProviderCheck(machineId: string, providerId: string): Promise<void> {
  const params = { provider_id: providerId, background: true };
  unwrap(await getRpcClient(machineId).callRpc(machineId, 'provider-probe', params));
}

export async function rpcAgentStatus(machineId: string, agents: string[]): Promise<Record<string, AgentStatus>> {
  const result = await getRpcClient(machineId).callRpc(machineId, 'agent-status', { agents });
  return unwrap<{ agents?: Record<string, AgentStatus> }>(result).agents ?? {};
}

/** Run the agent's own updater in the background; `rpcAgentStatus` follows it. */
export async function rpcAgentUpdate(machineId: string, agent: string): Promise<void> {
  unwrap(await getRpcClient(machineId).callRpc(machineId, 'agent-update', { agent }));
}

export function failedCheckStage(check: Pick<ProviderCheck, 'stage'>): string {
  const stages: Record<ProviderProbeResult['stage'], string> = {
    binary: 'Not installed',
    spawn: "Couldn't start",
    initialize: "Didn't answer the ACP handshake",
    session_new: "Couldn't open a session",
    ok: 'Failed',
  };
  return stages[check.stage ?? 'ok'];
}

/** The daemon routes `refresh-agent-models` (backend `vicoa/rpc/agent_models.py`). */
export const AGENT_MODELS_REFRESH_CAPABILITY = 'agent-models-refresh';

export function machineSupportsAgentModelsRefresh(machine: MachineLike): boolean {
  const caps = metadataOf(machine)?.capabilities;
  return Array.isArray(caps) && caps.some((c) => String(c) === AGENT_MODELS_REFRESH_CAPABILITY);
}

/** One agent's answer to `refresh-agent-models`. */
export interface AgentModelsRefreshResult {
  agent: string;
  installed?: boolean;
  /** The CLI ran (its version changed, or nothing was known yet). */
  probed?: boolean;
  models?: { id: string; label: string }[];
  error?: string;
}

/**
 * Ask the machine to re-read its agent CLIs' model lists. Cheap when nothing
 * changed (the daemon checks each CLI's fingerprint first); a CLI that did
 * change is asked again and the fresh list lands in the machine's cached
 * lists before this resolves, so a refetch of those shows it.
 */
export async function rpcRefreshAgentModels(
  machineId: string,
): Promise<Record<string, AgentModelsRefreshResult>> {
  const result = await getRpcClient(machineId).callRpc(machineId, 'refresh-agent-models', {});
  const parsed = unwrap<{ agents?: Record<string, AgentModelsRefreshResult> }>(result);
  return parsed.agents && typeof parsed.agents === 'object' ? parsed.agents : {};
}
