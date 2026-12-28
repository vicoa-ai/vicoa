'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

import { ChatInput, type ChatInputHandle } from '@/components/chat-input';
import { ComposerDropOverlay, useComposerDropZone } from '@/components/composer-drop-zone';
import { AgentPausedNotice } from '@/components/dashboard/agent-paused-notice';
import { resolveAgentType, vibingWord } from '@/components/dashboard/chat-message-item';
import { SessionTranscript } from '@/components/dashboard/session-transcript';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import { providerSetupHref } from '@/lib/agent-availability';
import type { SessionConfig } from '@/lib/agent-catalog';
import { prewarmAgent, startWithAgent } from '@/lib/agent-chat';
import type { AgentProfile, MachineSummary, MessageResponse } from '@/lib/backend-api';
import {
  clearAnnotationHandoff,
  loadAnnotationHandoff,
  saveSessionAnnotations,
} from '@/lib/chat-annotations';
import { lastSentIn, sentMessage, useIsFirstSending, type FirstSend } from '@/lib/first-send';
import { useRunPicker } from '@/lib/hooks/use-run-picker';
import { useNow } from '@/lib/hooks/use-session-liveness';
import { loadPickedConfig, savePickedConfig } from '@/lib/picked-config';
import { isMachineOnline } from '@/lib/session-liveness';
import { storedSessionConfig } from '@/lib/session-resume';
import type { ChatLane } from '@/lib/session-summary';
import { agentPrincipal, agentProfileBlockedReason } from '@/lib/use-agent-profiles';

/** An agent before the first message of a chat with it. */
export function AgentIntro({
  profile,
  machine,
  machinesLoaded = true,
  beside,
  replaces = null,
  draftKey,
  lane = null,
  inUse,
  onStarted,
}: {
  profile: AgentProfile;
  machine: MachineSummary | null;
  machinesLoaded?: boolean;
  /** The agent's folder for one more session beside its chat; null for the chat. */
  beside: string | null;
  /** The chat this one takes the place of, if there is one. */
  replaces?: string | null;
  draftKey: string;
  /** What a docked summary card leaves free. */
  lane?: ChatLane | null;
  /** The composer the window's keys go to. */
  inUse: boolean;
  onStarted: (sessionId: string) => void;
}) {
  const router = useRouter();
  const now = useNow();
  const online = isMachineOnline(machine, now);
  // The first message, from the moment it is sent. It stays while its chat opens.
  const [sent, setSent] = useState<MessageResponse | null>(null);
  const isSending = useIsFirstSending(draftKey) || sent !== null;
  const blocked = machine && agentProfileBlockedReason(profile, machine);
  const canSend = online && !blocked;

  // "Ask in new chat" left its quote for whichever composer opens.
  useState(() => {
    const quotes = loadAnnotationHandoff(draftKey);
    if (quotes.length === 0) return;
    saveSessionAnnotations(draftKey, quotes);
    clearAnnotationHandoff(draftKey);
  });

  const own = useMemo(() => storedSessionConfig(profile.agent, profile.config), [profile.agent, profile.config]);
  const [picked, setPicked] = useState(() => loadPickedConfig(draftKey));
  const pick = useCallback(
    (config: SessionConfig) => {
      setPicked(config);
      savePickedConfig(draftKey, config);
    },
    [draftKey],
  );
  const { config, run, missingAgents, modes, mode, onPickMode } = useRunPicker({
    machine,
    value: picked ?? own,
    onChange: pick,
  });

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const send = async (first: FirstSend): Promise<boolean> => {
    if (!machine) return false;
    // Files go up once there is a session, and their message with them.
    if (first.files.length === 0) setSent(sentMessage(first.message));
    const sessionId = await startWithAgent({
      profile,
      config,
      machine,
      beside,
      replaces,
      sendingKey: draftKey,
      send: first,
    });
    if (sessionId) savePickedConfig(draftKey, null);
    setSent((shown) => (sessionId ? (shown ?? lastSentIn(sessionId)) : null));
    // Whoever has moved on by now stays where they are.
    if (sessionId && mounted.current) onStarted(sessionId);
    return sessionId !== null;
  };

  const canPrewarm = canSend && !isSending;
  const prewarm = useCallback(() => {
    if (machine && canPrewarm) prewarmAgent({ profile, config, machine, beside, replaces });
  }, [canPrewarm, profile, config, machine, beside, replaces]);

  const inputRef = useRef<ChatInputHandle>(null);
  const drop = useComposerDropZone({
    enabled: canSend && !isSending,
    inUse,
    onDropFiles: ({ files, folderPaths }) => {
      if (folderPaths.length > 0) inputRef.current?.addFolderRefs(folderPaths);
      if (files.length > 0) inputRef.current?.addFiles(files);
    },
    onDropMention: (text) => inputRef.current?.addMention(text),
    onAddAnnotation: (quote, subject) => inputRef.current?.addAnnotation(quote, subject) ?? null,
    onCommentAnnotation: (id, comment, sendNow) =>
      inputRef.current?.commentAnnotation(id, comment, { send: sendNow }),
    sendsComments: true,
  });

  return (
    <div className="relative flex h-full min-h-0 flex-col" {...drop.handlers}>
      {drop.dragging && <ComposerDropOverlay />}
      <div
        className="relative flex min-h-0 flex-1 flex-col"
        style={lane ? { marginLeft: lane.left, marginRight: lane.right } : undefined}
      >
        {beside !== null && !sent ? (
          <Identity profile={profile} />
        ) : (
          <Opening profile={profile} greets={beside === null} sent={sent} />
        )}
      </div>
      <div
        className="flex-shrink-0 p-4"
        style={lane ? { paddingLeft: 16 + lane.left, paddingRight: 16 + lane.right } : undefined}
      >
        <div data-lane="center" className="mx-auto max-w-4xl">
          <AgentPausedNotice profile={profile} />
          <ChatInput
            ref={inputRef}
            windowInputs={inUse}
            canSendMessage={canSend}
            onFirstSend={send}
            onDraft={prewarm}
            shownAsSent={sent !== null}
            isSending={isSending}
            draftKey={draftKey}
            agentType={resolveAgentType(config.agent)}
            commandAgent={config.agent}
            usageProviderId={config.agent}
            projectPath={beside ?? undefined}
            machineId={machine?.machine_id}
            referencesEnabled
            placeholder={composerPlaceholder(profile, machine, machinesLoaded, online, blocked)}
            nextAgent={run.current}
            agents={run.agents}
            missingAgents={missingAgents}
            onSetUpAgent={(agentId) => router.push(providerSetupHref(agentId, machine?.machine_id ?? null))}
            onPickRun={run.onPick}
            permissionMode={mode}
            sessionPermissionModes={modes}
            onPermissionModeChange={onPickMode}
            opencodeAgentMode={mode}
            sessionOpencodeModes={modes}
            onOpencodeAgentModeChange={onPickMode}
          />
        </div>
      </div>
    </div>
  );
}

/** The chat as it will open: what the server puts at its top, already said,
 *  and the first message once it is sent. */
function Opening({
  profile,
  greets,
  sent,
}: {
  profile: AgentProfile;
  greets: boolean;
  sent: MessageResponse | null;
}) {
  const greeting = greets ? profile.greeting : null;
  const [openedAt] = useState(() => new Date().toISOString());
  const messages = useMemo<MessageResponse[]>(() => {
    const said = greeting && {
      id: 'greeting',
      content: greeting,
      sender_type: 'agent',
      created_at: sent?.created_at ?? openedAt,
      requires_user_input: false,
    };
    return [...(said ? [said] : []), ...(sent ? [sent] : [])];
  }, [greeting, openedAt, sent]);
  if (messages.length === 0) return null;
  return (
    <SessionTranscript
      messages={messages}
      agentTypeName={profile.agent}
      working={sent && vibingWord(sent.content)}
      startAt="bottom"
      alignToBottom
    />
  );
}

function Identity({ profile }: { profile: AgentProfile }) {
  return (
    <div data-lane="center" className="m-auto flex max-w-md flex-col items-center px-6 text-center font-mono">
      <PrincipalAvatar principal={agentPrincipal(profile)} size="lg" className="size-12" />
      <h2 className="mt-3.5 text-base font-medium">{profile.name}</h2>
    </div>
  );
}

function composerPlaceholder(
  profile: AgentProfile,
  machine: MachineSummary | null,
  machinesLoaded: boolean,
  online: boolean,
  blocked: string | null,
): string {
  if (!machinesLoaded || online) return blocked ?? `Message ${profile.name}`;
  if (!machine) return `Connect a computer for ${profile.name} to run on.`;
  return 'Your computer is offline. Bring it back online to start.';
}
