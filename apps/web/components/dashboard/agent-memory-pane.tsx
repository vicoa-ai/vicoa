'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import { Loader2 } from 'lucide-react';

import { LoadError } from '@/components/dashboard/load-error';
import { PANEL_BG } from '@/components/files-git-panel/styles';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import { ContentSwap } from '@/components/ui/swap';
import { askAgent } from '@/lib/agent-chat';
import {
  getBackendAPI,
  refusalReason,
  type AgentMemoryRevision,
  type AgentProfile,
} from '@/lib/backend-api';
import { useCurrentUserId } from '@/lib/hooks/use-current-user-id';
import { recordLoadFailure } from '@/lib/load-failure';
import { formatDateGroup } from '@/lib/message-grouping';
import { toast } from '@/lib/toast';
import {
  agentMemoryChanged,
  useAgentMemory,
  useAgentMemoryDraft,
  useAgentMemoryRevisions,
} from '@/lib/use-agent-memory';
import { agentPrincipal } from '@/lib/use-agent-profiles';

const MarkdownEditor = dynamic(
  () => import('@/components/files-git-panel/markdown-live-editor').then((m) => m.MarkdownLiveEditor),
  { ssr: false, loading: () => <div className="h-full w-full" style={{ backgroundColor: PANEL_BG }} /> },
);

const TIDY_UP =
  'Tidy up your memory: merge lines that say the same, drop what is out of date, and keep it short. Then tell me what you changed.';

const TOOL_BUTTON = 'h-7 cursor-pointer px-2 text-xs';

/** An agent's memory as a document you can edit, with its earlier versions. */
export function AgentMemoryPane({
  profile,
  onAsked,
}: {
  profile: AgentProfile;
  /** The agent was asked something in its chat: a good moment to show it. */
  onAsked?: (sessionId: string) => void;
}) {
  const [showsHistory, setShowsHistory] = useState(false);
  const { memory, error, reload } = useAgentMemory(profile.id);
  const { draft, edit, discard } = useAgentMemoryDraft(profile.id);
  const [saving, setSaving] = useState(false);
  const chatId = profile.chat_session_id;

  const save = async () => {
    if (!draft || saving) return;
    setSaving(true);
    try {
      const saved = await getBackendAPI(true).saveAgentMemory(profile.id, draft.content, draft.baseRevision);
      discard();
      agentMemoryChanged(profile.id, saved);
      toast.success('Memory saved');
    } catch (err) {
      console.error('Failed to save agent memory:', err);
      toast.error("Couldn't save the memory", { description: refusalReason(err) });
    } finally {
      setSaving(false);
    }
  };

  const askToTidyUp = async () => {
    if (chatId && (await askAgent(chatId, TIDY_UP))) onAsked?.(chatId);
  };

  if (error !== undefined) {
    return (
      <LoadError
        title="Couldn't load the memory"
        failure={recordLoadFailure(null, { error, startedAt: 0, failedAt: 0 })}
        onRetry={reload}
      />
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col bg-panel font-mono">
      <div className="flex min-h-9 shrink-0 items-center gap-1 border-b border-border px-2 py-1">
        <span className="flex min-w-0 flex-1 items-center gap-2 pl-1.5 text-xs text-muted-foreground">
          <PrincipalAvatar principal={agentPrincipal(profile)} size="xs" />
          <span className="truncate">{profile.name}</span>
        </span>
        {showsHistory ? (
          <Button variant="ghost" size="sm" className={TOOL_BUTTON} onClick={() => setShowsHistory(false)}>
            Back to memory
          </Button>
        ) : (
          <>
            {chatId && !!memory?.lines && (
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
            {!!memory?.revision && (
              <Button variant="ghost" size="sm" className={TOOL_BUTTON} onClick={() => setShowsHistory(true)}>
                History
              </Button>
            )}
            <Button size="sm" className={TOOL_BUTTON} disabled={!draft || saving} onClick={() => void save()}>
              {saving && <Loader2 className="size-3 animate-spin" />}
              Save
            </Button>
          </>
        )}
      </div>
      <ContentSwap value={showsHistory ? 'history' : 'memory'} className="min-h-0 flex-1">
        {showsHistory ? (
          <MemoryHistory profile={profile} onRestored={discard} />
        ) : memory ? (
          <div className="relative h-full">
            <MarkdownEditor
              path={`${profile.id}.md`}
              value={draft?.content ?? memory.content}
              onChange={(content) => edit(content, memory)}
              onSave={() => void save()}
            />
            {!(draft?.content ?? memory.content) && (
              <p className="pointer-events-none absolute inset-x-5 top-2.5 text-[13px] leading-[1.7] text-muted-foreground/60">
                Nothing yet. {profile.name} writes down what you ask it to remember. You can add to it here.
              </p>
            )}
          </div>
        ) : null}
      </ContentSwap>
    </div>
  );
}

function whatChanged({ action, revision, lines_added, lines_removed }: AgentMemoryRevision): string {
  const lines = (count: number) => (count === 1 ? '1 line' : `${count} lines`);
  if (action === 'restore') return 'Restored an earlier version';
  if (lines_added && !lines_removed) return `Added ${lines(lines_added)}`;
  if (lines_removed && !lines_added) return `Removed ${lines(lines_removed)}`;
  return revision === 1 ? 'Written' : 'Edited';
}

function MemoryHistory({ profile, onRestored }: { profile: AgentProfile; onRestored: () => void }) {
  const revisions = useAgentMemoryRevisions(profile.id);
  const userId = useCurrentUserId(getBackendAPI(true));
  const [restoring, setRestoring] = useState<number | null>(null);

  const restore = async (revision: number) => {
    setRestoring(revision);
    try {
      const memory = await getBackendAPI(true).restoreAgentMemory(profile.id, revision);
      onRestored();
      agentMemoryChanged(profile.id, memory);
    } catch (err) {
      console.error('Failed to restore agent memory:', err);
      toast.error("Couldn't restore that version", { description: refusalReason(err) });
    } finally {
      setRestoring(null);
    }
  };

  const madeIn = ({ author, session_name }: AgentMemoryRevision) => {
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
          )}
        </li>
      ))}
    </ul>
  );
}

export function AgentMemoryDialog({
  profile,
  open,
  onOpenChange,
  onAsked,
}: {
  profile: AgentProfile;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAsked?: (sessionId: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} focusField={false}>
      <DialogContent className="flex h-[min(70vh,640px)] max-w-2xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="px-4 py-3">
          <DialogTitle>Memory</DialogTitle>
        </DialogHeader>
        <div className="min-h-0 flex-1 border-t border-border">
          <AgentMemoryPane profile={profile} onAsked={onAsked} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
