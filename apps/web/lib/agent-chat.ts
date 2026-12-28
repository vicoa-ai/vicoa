/**
 * An agent's own chat, and more sessions beside it. Both run in the folder the
 * server keeps for the agent on the user's computers (`protocol/agent_chat.py`).
 *
 * Outside React, so a send finishes when the user moves on to another page.
 */

import posthog from 'posthog-js';

import { getInstanceDetail, postInstanceMessage } from '@/lib/agent-instance-api';
import { toSpawnMetadata, type SessionConfig } from '@/lib/agent-catalog';
import { getBackendAPI, type AgentProfile, type MachineSummary } from '@/lib/backend-api';
import {
  loadChat,
  postFirstMessage,
  resumeForSentMessage,
  sentMessage,
  setFirstSending,
  showUntilStored,
  type FirstSend,
} from '@/lib/first-send';
import { saveDraftForUnopenedChat } from '@/lib/message-draft';
import { isClosedByDesign, isMachineOnline } from '@/lib/session-liveness';
import { getSessionPrewarmer, machineSupportsPrewarm } from '@/lib/session-prewarm';
import { markSessionHasPrompt } from '@/lib/session-prompt-hint';
import { toast } from '@/lib/toast';
import { agentProfileBlockedReason, refreshAgentProfiles } from '@/lib/use-agent-profiles';
import { getWsClient, RpcError } from '@/lib/ws-client';

/** Where a new chat runs: the agent's own computer, else this one, else one
 *  that is online. */
export function machineForAgent(
  profile: Pick<AgentProfile, 'default_machine_id'>,
  machines: readonly MachineSummary[],
  localMachineId: string | null,
  now: number = Date.now(),
): MachineSummary | null {
  const byId = (id: string | null) => machines.find((machine) => machine.machine_id === id);
  const online = machines.filter((machine) => isMachineOnline(machine, now));
  return (
    byId(profile.default_machine_id) ??
    online.find((machine) => machine.machine_id === localMachineId) ??
    online[0] ??
    machines[0] ??
    null
  );
}

class SpawnRefused extends Error {}

function failureText(err: unknown): string | undefined {
  if (err instanceof SpawnRefused) return err.message;
  if (!(err instanceof RpcError)) return undefined;
  if (err.code === 'no_handler') return 'That computer is offline.';
  if (err.code === 'timeout') return "The computer didn't answer in time. Try again.";
  if (err.code === 'target_disconnected') return 'The computer disconnected. Try again in a moment.';
  return undefined;
}

export interface AgentSend {
  profile: AgentProfile;
  /** What it runs with this time. */
  config: SessionConfig;
  machine: MachineSummary;
  /** The agent's folder, for another session beside its chat; null for the
   *  chat itself, whose folder the server knows. */
  beside: string | null;
  /** The chat a new one takes the place of, if there is one. */
  replaces: string | null;
  /** What `useIsFirstSending` is asked with. */
  sendingKey: string;
  send: FirstSend;
}

type AgentStart = Pick<AgentSend, 'profile' | 'config' | 'beside' | 'replaces'>;

function spawnParams({ profile, config, beside, replaces }: AgentStart, prompt?: string): Record<string, unknown> {
  return {
    agent: config.agent,
    metadata: toSpawnMetadata(config, prompt),
    agent_profile_id: profile.id,
    ...(beside === null
      ? { agent_chat: true, ...(replaces ? { replaces_chat: replaces } : {}) }
      : { directory: beside }),
  };
}

/** Have the agent up by the time its first message is sent. */
export function prewarmAgent({ machine, ...start }: AgentStart & Pick<AgentSend, 'machine'>): void {
  if (!machineSupportsPrewarm(machine)) return;
  getSessionPrewarmer().request(machine.machine_id, spawnParams(start));
}

/** Start the agent with a first message. Resolves to its session, or to null
 *  when it didn't start and the message should stay in the composer. */
export async function startWithAgent({
  profile,
  config,
  machine,
  beside,
  replaces,
  sendingKey,
  send,
}: AgentSend): Promise<string | null> {
  setFirstSending(sendingKey, true);
  try {
    const blocked = agentProfileBlockedReason(profile, machine);
    if (blocked) throw new SpawnRefused(blocked);
    // An upload needs the session, so a message with files waits for it.
    const travelsAlong = send.files.length === 0;
    const result = await getWsClient().callRpc(
      machine.machine_id,
      'spawn-session',
      spawnParams({ profile, config, beside, replaces }, travelsAlong ? send.message : undefined),
    );
    if (result.error) throw new SpawnRefused(String(result.error));
    const sessionId = String(result.agent_instance_id ?? '');
    if (!sessionId) throw new SpawnRefused("The computer didn't say which session it started.");

    const wasOpen = result.already_open === true;
    if (!wasOpen) {
      posthog.capture('session_created', {
        agent_type: config.agent,
        worktree: 'none',
        agent_chat: beside === null,
      });
      markSessionHasPrompt(sessionId, true);
      await getWsClient().waitForEntity('agent_instances', sessionId);
    }
    refreshAgentProfiles();
    if (travelsAlong && !wasOpen) noteReferences(sessionId, send.taskIds);
    else await deliver(sessionId, send, wasOpen);
    try {
      await loadChat(sessionId);
      if (travelsAlong && !wasOpen) showUntilStored(sessionId, sentMessage(send.message));
    } catch (err) {
      console.error('Failed to load the chat before opening it:', err);
    }
    return sessionId;
  } catch (err) {
    console.error('Failed to start an agent session:', err);
    toast.error(`Couldn't start ${profile.name}`, { description: failureText(err) });
    return null;
  } finally {
    setFirstSending(sendingKey, false);
  }
}

function noteReferences(sessionId: string, taskIds: string[]): void {
  if (taskIds.length === 0) return;
  void getBackendAPI(true)
    .recordReferences(sessionId, taskIds)
    .catch((err: unknown) => console.error('Failed to record referenced tasks:', err));
}

/** Say something to the agent in its chat, from another page. */
export async function askAgent(chatId: string, message: string): Promise<boolean> {
  try {
    await postInstanceMessage(chatId, message);
  } catch (err) {
    console.error('Failed to send message:', err);
    toast.error("Couldn't send message");
    return false;
  }
  await wake(chatId);
  return true;
}

async function deliver(sessionId: string, send: FirstSend, resume: boolean): Promise<void> {
  try {
    await postFirstMessage(sessionId, send);
  } catch (err) {
    console.error('Failed to send message:', err);
    markSessionHasPrompt(sessionId, false);
    saveDraftForUnopenedChat(sessionId, send.message);
    toast.error("Couldn't send message");
    return;
  }
  if (resume) await wake(sessionId);
}

async function wake(sessionId: string): Promise<void> {
  try {
    const chat = await getInstanceDetail(sessionId, { messageLimit: 1 });
    if (isClosedByDesign(chat.status) || chat.live_state === 'agent_stopped') {
      await resumeForSentMessage(chat);
    }
  } catch (err) {
    console.error('Failed to look up the chat after sending to it:', err);
  }
}
