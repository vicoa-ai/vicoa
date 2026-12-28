'use client';

import { ChevronRight, Copy, GitCommitHorizontal, MoreHorizontal, Trash2, type LucideIcon } from 'lucide-react';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { copyText } from '@/lib/copy-text';
import { cn } from '@/lib/utils';
import { MachineBadge } from '@/components/dashboard/machine-badge';
import { NewSessionButton } from '@/components/dashboard/new-session-button';
import { PrHoverCard } from '@/components/dashboard/pr-hover-card';
import { prPresentation, type PrInfo } from '@/components/dashboard/pr-status';
import { CheckoutRefTag } from '@/components/checkout-ref-tag';
import { OpenInContextSubMenu, OpenInSubMenu } from '@/components/files-git-panel/open-in-menu';
import { WorkspaceRollupMark } from '@/components/dashboard/workspace-rollup-mark';
import { checkoutRefTag, type CheckoutRef } from '@/lib/checkout-ref';
import type { RollupSession, WorkspaceRollup } from '@/lib/workspace/rollup';

interface WorktreeAction {
  icon: LucideIcon;
  label: string;
  onSelect: () => void;
}

const ROW_BUTTON =
  'shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground/50 opacity-0 transition-opacity hover:text-muted-foreground focus-visible:opacity-100 group-hover/label:opacity-100';

export interface WorktreeSubGroupHeaderProps {
  label: string;
  /** What the checkout has checked out. A detached HEAD or a rebase in
      progress gets a tag beside the label; absent or a branch, no tag. */
  checkoutRef?: CheckoutRef;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onNewSession: (() => void) | null;
  /** Absolute path. Null when the checkout is on someone else's machine. */
  folder: { machineId: string | null; path: string } | null;
  /** Shown as a badge when the project's checkouts span machines. */
  machineLabel?: string | null;
  worktreeBranch?: string;
  /** No session runs here, so there is nothing to collapse: a click does what
      the "+" does. */
  empty?: boolean;
  /** Git no longer has a checkout at this folder. */
  missing?: boolean;
  onRequestDelete?: () => void;
  /** This branch's pull request, when it has one. Recolors the branch icon and
      makes the whole row open the PR panel on hover; absent (no PR, no `gh`,
      no GitHub) renders the plain grey branch icon this row has always shown. */
  pr?: PrInfo | null;
  /** The row is a workspace: clicking its name opens it, and only the chevron
      collapses it. Absent, the whole row collapses as it always has. */
  onOpen?: () => void;
  rollup?: WorkspaceRollup<RollupSession> | null;
  /** Its sessions are all drawn under the ones that started them, elsewhere in
      the list: it opens them, and has nothing of its own to unfold. */
  drawnElsewhere?: boolean;
  /** Collapsed over the session in view: drawn as that session's row would be. */
  current?: boolean;
}

/** One row header under a split project group: the main folder or a worktree. */
export function WorktreeSubGroupHeader({
  label,
  checkoutRef,
  collapsed,
  onToggleCollapsed,
  onNewSession,
  folder,
  machineLabel,
  worktreeBranch,
  empty = false,
  missing = false,
  onRequestDelete,
  pr,
  onOpen,
  rollup,
  drawnElsewhere = false,
  current = false,
}: WorktreeSubGroupHeaderProps) {
  const { icon: prIcon, className: branchIconClassName } = prPresentation(pr);
  // A detached checkout is on a commit, so it gets the commit glyph, unless a
  // PR (found by its head commit) recolors the row.
  const BranchIcon = !pr && checkoutRef?.kind === 'detached' ? GitCommitHorizontal : prIcon;
  const refTitle = checkoutRef ? checkoutRefTag(checkoutRef)?.title : undefined;
  // One size for every state, PR or not. PR data lands a beat after the sidebar
  // first paints, so a size that depended on it would jog every branch row in
  // the list a second after load; only the glyph and colour may change.
  const branchIcon = <BranchIcon className={cn('h-3.5 w-3.5 shrink-0', branchIconClassName)} />;
  const startOnClick = empty ? onNewSession : null;
  // A folder that is gone has nothing to open, but its path still says where
  // it was.
  const openIn = folder && !missing ? { machineId: folder.machineId, cwd: folder.path } : null;
  const actions: WorktreeAction[] = [
    ...(folder ? [{ icon: Copy, label: 'Copy path', onSelect: () => void copyText(folder.path, 'path') }] : []),
    ...(onRequestDelete ? [{ icon: Trash2, label: 'Delete', onSelect: onRequestDelete }] : []),
  ];

  const chevron = (
    <ChevronRight
      className={cn(
        'h-3.5 w-3.5 shrink-0 text-muted-foreground/50 transition-transform group-hover/label:text-muted-foreground',
        !collapsed && 'rotate-90',
      )}
    />
  );

  const header = (
    // The hover card's panel is portaled out, so its own buttons never nest
    // inside the collapse button below. `select-none` stops a right-click from
    // starting a text selection on the label instead of opening the context
    // menu.
    <PrHoverCard pr={pr} branch={worktreeBranch ?? label}>
      <div
        className={cn(
          // As tall as a session row, so the two read as one list.
          'group/label relative flex min-h-7 w-full select-none items-center gap-1 py-1 pl-4.5 pr-2',
          current && collapsed && 'rounded-md bg-foreground/[0.08] dark:bg-foreground/10',
        )}
      >
        <button
          type="button"
          onClick={startOnClick ?? onOpen ?? onToggleCollapsed}
          aria-expanded={startOnClick || onOpen ? undefined : !collapsed}
          className={cn(
            'flex min-w-0 cursor-pointer items-center gap-1 text-left',
            // A workspace row's chevron is its own button, right after the name.
            !(onOpen && !startOnClick) && 'flex-1',
          )}
        >
          {branchIcon}
          <span
            title={refTitle}
            className={cn(
              'truncate text-xs font-light text-muted-foreground/60',
              missing && 'line-through text-muted-foreground/40',
            )}
          >
            {label}
          </span>
          {checkoutRef && <CheckoutRefTag checkoutRef={checkoutRef} />}
          {machineLabel && <MachineBadge label={machineLabel} />}
          {missing && (
            <span
              title="This worktree's folder no longer exists"
              className="shrink-0 rounded border border-border/60 px-1 text-[9px] leading-4 text-muted-foreground/50"
            >
              deleted
            </span>
          )}
          {!startOnClick && !onOpen && chevron}
        </button>
        {!startOnClick && onOpen && (
          <>
            {!drawnElsewhere && (
              <button
                type="button"
                onClick={onToggleCollapsed}
                aria-expanded={!collapsed}
                aria-label={collapsed ? `Expand ${label}` : `Collapse ${label}`}
                className="flex shrink-0 cursor-pointer items-center self-stretch"
              >
                {chevron}
              </button>
            )}
            {/* The rest of the row opens it too; the name is the keyboard's way. */}
            <span aria-hidden onClick={onOpen} className="flex-1 cursor-pointer self-stretch" />
          </>
        )}
        {(collapsed || drawnElsewhere) && rollup && <WorkspaceRollupMark rollup={rollup} />}
        {onRequestDelete && (
          // Takes room only while the row is hovered, and grows to the left:
          // the ⋯ and "+" stay put, and a long branch name keeps its width.
          <button
            type="button"
            onClick={onRequestDelete}
            title={`Delete ${label}`}
            aria-label={`Delete ${label}`}
            className={cn(
              ROW_BUTTON,
              '-ml-1 w-0 overflow-hidden px-0 focus-visible:ml-0 focus-visible:w-4 focus-visible:px-0.5 group-hover/label:ml-0 group-hover/label:w-4 group-hover/label:px-0.5',
            )}
          >
            <Trash2 className="h-3 w-3" />
          </button>
        )}
        {actions.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" title="More" aria-label={`More actions for ${label}`} className={ROW_BUTTON}>
                <MoreHorizontal className="h-3 w-3" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="font-mono">
              {openIn && <OpenInSubMenu {...openIn} />}
              {actions.map(({ icon: Icon, label: actionLabel, onSelect }) => (
                <DropdownMenuItem key={actionLabel} className="text-xs" onSelect={onSelect}>
                  <Icon />
                  {actionLabel}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {onNewSession && <NewSessionButton label={label} onClick={onNewSession} />}
      </div>
    </PrHoverCard>
  );

  if (actions.length === 0) return header;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{header}</ContextMenuTrigger>
      <ContextMenuContent className="font-mono">
        {openIn && <OpenInContextSubMenu {...openIn} />}
        {actions.map(({ icon: Icon, label: actionLabel, onSelect }) => (
          <ContextMenuItem key={actionLabel} className="text-xs" onSelect={onSelect}>
            <Icon className="text-muted-foreground" />
            {actionLabel}
          </ContextMenuItem>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  );
}
