import type { MessageResponse } from '@/lib/backend-api';
import { workspaceRelativePath, type WorkspaceContext } from '@/lib/message-links';
import type { TranscriptItem } from '@/components/dashboard/session-transcript';
import { isFusableToolUse } from '@/components/dashboard/subagent-group';
import {
  editedFilesInRun,
  type EditedFileSummary,
  type ToolUseAgentType,
} from '@/components/dashboard/tool-use-parsing';
import { isUserMessage, type TurnFold } from '@/components/dashboard/turn-folds';

function toolMessages(item: TranscriptItem, agentType: ToolUseAgentType): MessageResponse[] {
  if (item.type === 'tool-group') return item.messages;
  if (item.type === 'subagent-group') return item.messages.filter((message) => isFusableToolUse(message, agentType));
  return [];
}

export function turnFilesExpandedKey(replyKey: string): string {
  return `files-${replyKey}`;
}

/** Keyed by the turn's last reply. A turn without a fold is left out: its tool
 *  rows still show, and they name the files. */
export function computeTurnFiles(
  items: TranscriptItem[],
  folds: TurnFold[],
  agentTypeOf: (item: TranscriptItem) => ToolUseAgentType,
  workspace: WorkspaceContext,
): Map<string, EditedFileSummary[]> {
  const files = new Map<string, EditedFileSummary[]>();
  const turnByReply = new Map<string, { contents: string[]; agentType?: ToolUseAgentType }>(
    folds.map((fold) => [fold.lastReplyKey, { contents: [] }]),
  );
  const replyAfter = new Map(folds.map((fold) => [fold.afterKey, fold.lastReplyKey]));
  let turn: { contents: string[]; agentType?: ToolUseAgentType } | undefined;
  for (const item of items) {
    if (item.type === 'message' && isUserMessage(item.message)) {
      turn = turnByReply.get(replyAfter.get(item.key) ?? '');
      if (turn) turn.agentType = agentTypeOf(item);
    } else if (turn?.agentType) {
      turn.contents.push(...toolMessages(item, turn.agentType).map((message) => message.content));
    }
  }
  const fileKey = (path: string) => workspaceRelativePath(path, workspace) ?? path;
  for (const [replyKey, { contents, agentType }] of turnByReply) {
    const changed = agentType ? editedFilesInRun(contents, agentType, fileKey) : [];
    if (changed.length > 0) files.set(replyKey, changed);
  }
  return files;
}
