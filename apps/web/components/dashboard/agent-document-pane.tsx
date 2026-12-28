'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import { ChevronLeft, Loader2 } from 'lucide-react';

import { LoadError } from '@/components/dashboard/load-error';
import { PANEL_BG } from '@/components/files-git-panel/styles';
import { Button } from '@/components/ui/button';
import { MessageMarkdown } from '@/components/ui/message-markdown';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import { ContentSwap } from '@/components/ui/swap';
import { askAgent } from '@/lib/agent-chat';
import {
  getBackendAPI,
  refusalReason,
  type AgentDocumentName,
  type AgentDocumentRevision,
  type AgentProfile,
} from '@/lib/backend-api';
import { useCurrentUserId } from '@/lib/hooks/use-current-user-id';
import { recordLoadFailure } from '@/lib/load-failure';
import { formatDateGroup } from '@/lib/message-grouping';
import { toast } from '@/lib/toast';
import {
  agentDocumentChanged,
  useAgentDocument,
  useAgentDocumentDraft,
  useAgentDocumentRevisions,
} from '@/lib/use-agent-document';
import { agentPrincipal } from '@/lib/use-agent-profiles';

const MarkdownEditor = dynamic(
  () => import('@/components/files-git-panel/markdown-live-editor').then((m) => m.MarkdownLiveEditor),
  { ssr: false, loading: () => <div className="h-full w-full" style={{ backgroundColor: PANEL_BG }} /> },
);

const TIDY_UP =
  'Tidy up your memory: merge lines that say the same, drop what is out of date, and keep it short. Then tell me what you changed.';

const TOOL_BUTTON = 'h-7 cursor-pointer px-2 text-xs';

export const DOCUMENT_TITLES: Record<AgentDocumentName, string> = {
  instructions: 'Instructions',
  memory: 'Memory',
};

export function emptyDocumentHint(name: AgentDocumentName, { name: agent }: AgentProfile): string {
  return name === 'memory'
    ? `Nothing yet. ${agent} writes down what you ask it to remember.`
    : `What ${agent} is for, and how it should work.`;
}

/** Everyone on a team shapes its agent's memory; its instructions are for those
 *  who can edit the agent. */
export function canWriteDocument(name: AgentDocumentName, profile: AgentProfile): boolean {
  return name === 'memory' || profile.can_edit !== false;
}

/** One of an agent's documents, to read and edit, with its earlier versions. */
export function AgentDocumentPane({
  profile,
  name,
  onBack,
  onAsked,
}: {
  profile: AgentProfile;
  name: AgentDocumentName;
  onBack: () => void;
  /** The agent was asked something in its chat: a good moment to show it. */
  onAsked: (sessionId: string) => void;
}) {
  const [showsHistory, setShowsHistory] = useState(false);
  const { document, error, reload } = useAgentDocument(profile.id, name);
  const { draft, edit, discard } = useAgentDocumentDraft(profile.id, name);
  const [saving, setSaving] = useState(false);
  const chatId = profile.chat_session_id;
  const title = DOCUMENT_TITLES[name];
  const canWrite = canWriteDocument(name, profile);

  const save = async () => {
    if (!draft || saving) return;
    setSaving(true);
    try {
      const saved = await getBackendAPI(true).saveAgentDocument(profile.id, name, draft.content, draft.baseRevision);
      discard();
      agentDocumentChanged(profile.id, name, saved);
      toast.success(`${title} saved`, {
        description: name === 'instructions' && chatId ? 'It follows them from your next message.' : undefined,
      });
    } catch (err) {
      console.error(`Failed to save agent ${name}:`, err);
      toast.error(`Couldn't save the ${name}`, { description: refusalReason(err) });
    } finally {
      setSaving(false);
    }
  };

  const askToTidyUp = async () => {
    if (chatId && (await askAgent(chatId, TIDY_UP))) onAsked(chatId);
  };

  if (error !== undefined) {
    return (
      <LoadError
        title={`Couldn't load the ${name}`}
        failure={recordLoadFailure(null, { error, startedAt: 0, failedAt: 0 })}
        onRetry={reload}
      />
    );
  }
  const content = draft?.content ?? document?.content ?? '';
  return (
    <div className="flex h-full min-h-0 flex-col bg-panel font-mono">
      <div className="flex min-h-10 shrink-0 items-center gap-1 px-2 py-1">
        <button
          type="button"
          onClick={() => (showsHistory ? setShowsHistory(false) : onBack())}
          className="mr-auto flex h-7 min-w-0 cursor-pointer items-center gap-1 rounded-md pl-1 pr-2 text-xs transition-colors hover:bg-foreground/[0.06]"
        >
          <ChevronLeft className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{showsHistory ? `${title} history` : title}</span>
        </button>
        {!showsHistory && (
          <>
            {name === 'memory' && chatId && !!document?.lines && (
              <Button
                variant="ghost"
                size="sm"
                className={TOOL_BUTTON}
                disabled={draft !== null}
                title={draft ? 'Save your changes first' : undefined}
                onClick={() => void askToTidyUp()}
              >
                Ask {profile.name} to tidy up
              </Button>
            )}
            {!!document?.revision && (
              <Button variant="ghost" size="sm" className={TOOL_BUTTON} onClick={() => setShowsHistory(true)}>
                History
              </Button>
            )}
            {canWrite && (
              <Button size="sm" className={TOOL_BUTTON} disabled={!draft || saving} onClick={() => void save()}>
                {saving && <Loader2 className="size-3 animate-spin" />}
                Save
              </Button>
            )}
          </>
        )}
      </div>
      <ContentSwap value={showsHistory ? 'history' : 'document'} className="min-h-0 flex-1">
        {showsHistory ? (
          <DocumentHistory profile={profile} name={name} canRestore={canWrite} onRestored={discard} />
        ) : !document ? null : canWrite ? (
          <MarkdownEditor
            prose
            placeholder={emptyDocumentHint(name, profile)}
            path={`${profile.id}-${name}.md`}
            value={content}
            onChange={(next) => edit(next, document)}
            onSave={() => void save()}
          />
        ) : (
          <div className="custom-scrollbar h-full overflow-y-auto px-5 pb-10 pt-2.5 text-[13px] leading-[1.7]">
            {content ? (
              <MessageMarkdown>{content}</MessageMarkdown>
            ) : (
              <p className="text-muted-foreground/60">Nothing yet.</p>
            )}
          </div>
        )}
      </ContentSwap>
    </div>
  );
}

function whatChanged({ action, revision, lines_added, lines_removed }: AgentDocumentRevision): string {
  const lines = (count: number) => (count === 1 ? '1 line' : `${count} lines`);
  if (action === 'restore') return 'Restored an earlier version';
  if (action === 'tidy') return 'Tidied up';
  if (revision === 1) return 'Written';
  if (lines_added && !lines_removed) return `Added ${lines(lines_added)}`;
  if (lines_removed && !lines_added) return `Removed ${lines(lines_removed)}`;
  return 'Edited';
}

function DocumentHistory({
  profile,
  name,
  canRestore,
  onRestored,
}: {
  profile: AgentProfile;
  name: AgentDocumentName;
  canRestore: boolean;
  onRestored: () => void;
}) {
  const revisions = useAgentDocumentRevisions(profile.id, name);
  const userId = useCurrentUserId(getBackendAPI(true));
  const [restoring, setRestoring] = useState<number | null>(null);

  const restore = async (revision: number) => {
    setRestoring(revision);
    try {
      const restored = await getBackendAPI(true).restoreAgentDocument(profile.id, name, revision);
      onRestored();
      agentDocumentChanged(profile.id, name, restored);
    } catch (err) {
      console.error(`Failed to restore agent ${name}:`, err);
      toast.error("Couldn't restore that version", { description: refusalReason(err) });
    } finally {
      setRestoring(null);
    }
  };

  const madeIn = ({ author, session_name }: AgentDocumentRevision) => {
    if (!author) return session_name ? `Chat “${session_name}”` : `By ${profile.name}`;
    return author.user_id === userId ? 'Edited here' : `Edited by ${author.name ?? 'someone on the team'}`;
  };

  return (
    <ul className="custom-scrollbar h-full overflow-y-auto p-2">
      {revisions?.map((revision, index) => (
        <li key={revision.revision} className="flex items-start gap-2.5 rounded-lg px-2.5 py-2 text-xs">
          <PrincipalAvatar
            principal={
              revision.author
                ? {
                    type: 'user',
                    id: revision.author.user_id,
                    name: revision.author.name,
                    avatarImageUri: revision.author.avatar_image_uri,
                  }
                : agentPrincipal(profile)
            }
            size="sm"
          />
          <div className="min-w-0 flex-1 leading-relaxed">
            <p className="flex gap-1.5">
              {whatChanged(revision)}
              {!!revision.lines_added && (
                <span className="text-emerald-600 dark:text-emerald-400">+{revision.lines_added}</span>
              )}
              {!!revision.lines_removed && (
                <span className="text-red-600 dark:text-red-400">−{revision.lines_removed}</span>
              )}
            </p>
            {revision.line && (
              <p title={revision.line} className="truncate text-muted-foreground">
                {revision.line}
              </p>
            )}
            <p className="truncate text-muted-foreground/70">
              {formatDateGroup(new Date(revision.created_at))}, {madeIn(revision)}
            </p>
          </div>
          {index === 0 ? (
            <span className="py-1 text-muted-foreground/70">Current</span>
          ) : (
            canRestore && (
              <Button
                variant="outline"
                size="sm"
                className={TOOL_BUTTON}
                disabled={restoring !== null}
                onClick={() => void restore(revision.revision)}
              >
                {restoring === revision.revision && <Loader2 className="size-3 animate-spin" />}
                Restore
              </Button>
            )
          )}
        </li>
      ))}
    </ul>
  );
}
