/**
 * Signing a coding agent in on one of the user's machines, from the app: the
 * daemon runs the agent's own sign-in there (backend
 * `vicoa/rpc/agent_sign_in.py`) and the user finishes it in a browser.
 */

import type { MachineSummary, MessageResponse } from '@/lib/backend-api';
import { isActionRecord } from '@/lib/control-messages';
import { sessionMessageOf } from '@/lib/session-messages';
import { isSettingControl } from '@/lib/setting-changes';
import { getRpcClient, RpcError } from '@/lib/ws-client';

const AGENT_SIGN_IN_CAPABILITY = 'agent-sign-in';
const SIGN_IN_AGENTS: ReadonlySet<string> = new Set(['claude', 'codex', 'antigravity']);

export function canSignInFromApp(machine: Pick<MachineSummary, 'metadata'>, agentId: string): boolean {
  const capabilities = machine.metadata?.capabilities;
  return (
    SIGN_IN_AGENTS.has(agentId) && Array.isArray(capabilities) && capabilities.includes(AGENT_SIGN_IN_CAPABILITY)
  );
}

const PHASES = ['starting', 'waiting', 'done', 'failed'] as const;

export interface AgentSignIn {
  id: string;
  phase: (typeof PHASES)[number];
  /** The page ends on a code that the user brings back here. */
  takesCode: boolean;
  /** The agent opens the page in the machine's own browser. */
  opensPage: boolean;
  url?: string;
  /** The user types this code into the page. */
  userCode?: string;
  error?: string;
  /** What the agent's CLI printed, sent for as long as there is no link in it. */
  output?: string;
  /** Why the code just sent was turned down; the agent still waits for a right one. */
  refused?: string;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

export function parseAgentSignIn(result: Record<string, unknown>): AgentSignIn {
  const id = text(result.id);
  const phase = PHASES.find((name) => name === result.phase);
  if (!id || !phase) throw new RpcError(text(result.error) ?? 'bad_result');
  const url = text(result.url);
  return {
    id,
    phase,
    takesCode: result.takes_code === true,
    opensPage: result.opens_page === true,
    url: url?.startsWith('https://') ? url : undefined,
    userCode: text(result.user_code),
    error: text(result.error),
    output: text(result.output),
    refused: text(result.refused),
  };
}

export function isSigningIn(signIn: AgentSignIn): boolean {
  return signIn.phase === 'starting' || signIn.phase === 'waiting';
}

async function call(machineId: string, method: string, params: Record<string, unknown>): Promise<AgentSignIn> {
  return parseAgentSignIn(await getRpcClient(machineId).callRpc(machineId, method, params));
}

/** `browser`: the user is at the machine, so the page can open there and report back by itself. */
export function rpcStartAgentSignIn(machineId: string, agent: string, browser: boolean): Promise<AgentSignIn> {
  return call(machineId, 'agent-sign-in', { agent, browser });
}

export function rpcAgentSignInStatus(machineId: string, id: string): Promise<AgentSignIn> {
  return call(machineId, 'agent-sign-in-status', { id });
}

export function rpcSubmitAgentSignInCode(machineId: string, id: string, code: string): Promise<AgentSignIn> {
  return call(machineId, 'agent-sign-in-code', { id, code });
}

export async function rpcCancelAgentSignIn(machineId: string, id: string): Promise<void> {
  await getRpcClient(machineId).callRpc(machineId, 'agent-sign-in-cancel', { id });
}

export interface SignInPrompt {
  messageId: string;
  agent: string;
  /** Null when it isn't in view, or isn't the user's own to send again. */
  unanswered: MessageResponse | null;
}

function signInAgentOf(message: MessageResponse): string | undefined {
  const signIn = message.message_metadata?.sign_in;
  return signIn && typeof signIn === 'object' && 'agent' in signIn ? text(signIn.agent) : undefined;
}

export function asksToSignIn(message: MessageResponse): boolean {
  return signInAgentOf(message) !== undefined;
}

/** The sign-in the chat is waiting on, if the last message the user sent failed for want of one. */
export function findSignInPrompt(messages: readonly MessageResponse[]): SignInPrompt | null {
  let failed: Omit<SignInPrompt, 'unanswered'> | null = null;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    const sender = message.sender_type.toLowerCase();
    if (sender === 'user' || sender === 'human') {
      if (isActionRecord(message.content) || isSettingControl(message)) continue;
      return failed && { ...failed, unanswered: sessionMessageOf(message) ? null : message };
    }
    const agent = signInAgentOf(message);
    if (agent && !failed) failed = { messageId: message.id, agent };
  }
  return failed && { ...failed, unanswered: null };
}
