'use client';

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Loader2 } from 'lucide-react';
import useSWRInfinite from 'swr/infinite';
import { ChatInput, type ChatInputHandle } from '@/components/chat-input';
import { ComposerDropOverlay, useComposerDropZone } from '@/components/composer-drop-zone';
import { resolveAgentType } from '@/components/dashboard/chat-message-item';
import { LoadError } from '@/components/dashboard/load-error';
import { SessionTranscript } from '@/components/dashboard/session-transcript';
import { AGENT_CATALOG_FALLBACK, effortLabel, runningSessionAgent, type CachedAgentEntry } from '@/lib/agent-catalog';
import type { MessageResponse } from '@/lib/backend-api';
import { useAgentDashboard } from '@/lib/contexts/agent-dashboard-context';
import { importAndSend, useIsFirstSending, type FirstSend } from '@/lib/first-send';
import { useMachineAgentModels } from '@/lib/hooks/use-machine-agent-models';
import { useRevealClass } from '@/lib/hooks/use-reveal-class';
import { useNow } from '@/lib/hooks/use-session-liveness';
import { recordLoadFailure } from '@/lib/load-failure';
import { extractSessionConfigFromInstance } from '@/lib/session-config-utils';
import {
  canShowLocalSessionsOf,
  DaemonError,
  importKey,
  readLocalSession,
  type LocalMessage,
  type LocalTranscript,
} from '@/lib/session-import';
import { useImportStates } from '@/lib/session-import-queue';
import { liveStateHint, liveStateLabel } from '@/lib/session-liveness';
import { useMachines } from '@/lib/use-machines';
import { findGroup, pinTab, updateTabRef, type LocalSessionRef } from '@/lib/workspace/layout';
import type { TabBodyProps } from './tab-kinds';
import { useGroupId, useWorkspace } from './workspace-context';

export function LocalSessionTabBody({ tab }: TabBodyProps) {
  if (tab.ref.kind !== 'local-session') return null;
  return <LocalSession key={importKey(tab.ref)} tabId={tab.id} session={tab.ref} preview={!!tab.preview} />;
}

function useTranscript(session: LocalSessionRef) {
  const key = importKey(session);
  const { data, error, size, setSize, mutate, isValidating } = useSWRInfinite(
    (index: number, previous: LocalTranscript | null) => {
      if (index === 0) return ['local-session', key, null] as const;
      return previous?.hasOlder ? (['local-session', key, previous.messages[0].index] as const) : null;
    },
    ([, , before]) => readLocalSession(session, before ?? undefined),
    { shouldRetryOnError: (err) => !(err instanceof DaemonError) },
  );
  const messages = useMemo(
    () => (data ?? []).flatMap((page) => page.messages).sort((a, b) => a.index - b.index),
    [data],
  );
  return {
    newest: data?.[0] ?? null,
    messages,
    hasOlder: data?.at(-1)?.hasOlder ?? false,
    loadOlder: () => void setSize(size + 1),
    loadingOlder: isValidating && size > (data?.length ?? 0),
    error: data ? undefined : error,
    retry: async () => {
      await mutate();
    },
  };
}

function toMessage(nativeId: string, message: LocalMessage): MessageResponse {
  return {
    id: `${nativeId}:${message.index}`,
    content: message.content,
    sender_type: message.sender,
    created_at: message.createdAt,
    requires_user_input: false,
    message_metadata: message.metadata,
  };
}

function configChips(
  agentId: string,
  config: Record<string, unknown>,
  machineModels: CachedAgentEntry[] | undefined,
) {
  const { model, effort, permissionMode, opencodeMode } = extractSessionConfigFromInstance({ session_config: config });
  const agent = runningSessionAgent(AGENT_CATALOG_FALLBACK, agentId, [], model, machineModels);
  const nameOf = (options: { id: string; label: string }[] | null | undefined, id: string) =>
    options?.find((option) => option.id === id)?.label ?? id;
  return {
    currentModel: model,
    sessionModels: model ? [{ id: model, label: nameOf(agent?.models, model) }] : [],
    currentEffort: effort,
    sessionEfforts: effort ? [{ id: effort, label: effortLabel(effort, agent) }] : [],
    permissionMode,
    sessionPermissionModes: permissionMode
      ? [{ value: permissionMode, label: nameOf(agent?.permission_modes, permissionMode) }]
      : [],
    opencodeAgentMode: opencodeMode,
    sessionOpencodeModes: opencodeMode ? [{ value: opencodeMode, label: nameOf(agent?.modes, opencodeMode) }] : [],
  };
}

function LocalSession({ tabId, session, preview }: { tabId: string; session: LocalSessionRef; preview: boolean }) {
  const ws = useWorkspace();
  const { api } = useAgentDashboard();
  const groupId = useGroupId();
  const { newest, messages, hasOlder, loadOlder, loadingOlder, error, retry } = useTranscript(session);
  const revealClass = useRevealClass(newest === null);

  const now = useNow();
  const { machines } = useMachines();
  const machine = machines?.find((m) => m.machine_id === session.machineId);
  const online = !!machine && canShowLocalSessionsOf(machine, now);
  const isSending = useIsFirstSending(session);

  const { update } = ws;
  const importState = useImportStates().get(importKey(session));
  const importedAs = importState?.phase === 'done' ? importState.instanceId : (newest?.instanceId ?? null);
  useEffect(() => {
    if (importedAs === null || isSending) return;
    update((l) => updateTabRef(l, tabId, { kind: 'session', instanceId: importedAs }));
  }, [importedAs, isSending, update, tabId]);

  const send = useCallback(
    async (first: FirstSend) => {
      if (preview) update((l) => pinTab(l, tabId));
      return (await importAndSend(session, first)) !== null;
    },
    [preview, update, tabId, session],
  );

  const inputRef = useRef<ChatInputHandle>(null);
  const inUse = ws.layout.focusedGroupId === groupId && findGroup(ws.layout.root, groupId)?.activeTabId === tabId;
  const canSend = newest !== null && online;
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

  const transcript = useMemo(
    () => messages.map((message) => toMessage(session.nativeId, message)),
    [messages, session.nativeId],
  );
  const machineModels = useMachineAgentModels(api, session.machineId)?.models[session.agent];
  const chips = useMemo(
    () => configChips(session.agent, newest?.config ?? {}, machineModels),
    [session.agent, newest?.config, machineModels],
  );

  if (error !== undefined) {
    return (
      <LoadError
        title="Couldn't load this session"
        failure={recordLoadFailure(null, { error, startedAt: 0, failedAt: 0 })}
        reason={error instanceof DaemonError ? error.message : online ? undefined : (liveStateLabel('machine_offline') ?? undefined)}
        onRetry={retry}
      />
    );
  }
  if (newest === null || (importedAs !== null && !isSending)) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      </div>
    );
  }
  return (
    <div className={`relative flex h-full min-h-0 flex-col ${revealClass ?? ''}`} {...drop.handlers}>
      {drop.dragging && <ComposerDropOverlay />}
      <SessionTranscript
        messages={transcript}
        agentTypeName={session.agent}
        projectPath={newest.cwd}
        startAt="bottom"
        alignToBottom
        hasOlder={hasOlder}
        loadingOlder={loadingOlder}
        onLoadOlder={loadOlder}
      />
      <div className="flex-shrink-0 bg-muted/10 p-4">
        <div className="mx-auto max-w-4xl">
          <ChatInput
            ref={inputRef}
            windowInputs={inUse}
            canSendMessage={canSend}
            onFirstSend={send}
            isSending={isSending}
            draftKey={importKey(session)}
            agentType={resolveAgentType(session.agent)}
            commandAgent={session.agent}
            agentLogoName={session.agent}
            projectPath={newest.cwd ?? undefined}
            machineId={session.machineId}
            controlSettingsReadOnly
            referencesEnabled
            placeholder={
              online ? 'Send a message to import and continue' : (liveStateHint('machine_offline') ?? undefined)
            }
            {...chips}
          />
        </div>
      </div>
    </div>
  );
}
