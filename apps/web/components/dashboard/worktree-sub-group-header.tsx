'use client';

import {
  ChevronRight,
  GitCommitHorizontal,
  MoreHorizontal,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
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
import { cn } from '@/lib/utils';
import { MachineBadge } from '@/components/dashboard/machine-badge';
import { NewSessionButton, newSessionHref } from '@/components/dashboard/new-session-button';
import { PrHoverCard } from '@/components/dashboard/pr-hover-card';
import { prPresentation, type PrInfo } from '@/components/dashboard/pr-status';
import { CheckoutRefTag } from '@/components/checkout-ref-tag';
import { WorkspaceRollupMark } from '@/components/dashboard/workspace-rollup-mark';
import { checkoutRefTag, type CheckoutRef } from '@/lib/checkout-ref';
import type { RollupSession, WorkspaceRollup } from '@/lib/workspace/rollup';

interface WorktreeAction {
  key: string;
  icon: LucideIcon;
  label: string;
  onSelect: () => void;
}

export interface WorktreeSubGroupHeaderProps {
  label: string;
  /** What the checkout has checked out. A detached HEAD or a rebase in
      progress gets a tag beside the label; absent or a branch, no tag. */
  checkoutRef?: CheckoutRef;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /** Target of this group's "+" — the PROJECT's folder (the repo's main
      checkout), never the worktree — or null to hide it. */
  newSessionDirectory: string | null;
  /** The machine this checkout is on: its "+" starts there, since the folder
      is a path on that machine. Null when the sessions carry no machine. */
  machineId?: string | null;
  /** Shown as a badge when the project's checkouts span machines. */
  machineLabel?: string | null;
  /** Preselect this worktree on the new-session page; absent for main. */
  worktreePath?: string;
  worktreeBranch?: string;
  /** No session runs in this worktree. With a "+" target, clicking the row
      does what the "+" does, since there is nothing to collapse. */
  empty?: boolean;
  /** Git no longer has a checkout at this folder: the row reads as deleted.
      Its actions are unchanged — "Delete" still archives the sessions that
      were started in it, and the (already gone) folder counts as removed. */
  missing?: boolean;
  onNavigate: (href: string) => void;
  /** When set, the row is removable: it gets both a right-click menu and a
      hover three-dot menu wired to this *same* action. Omitted for the main
      checkout and unmanaged worktrees, which render as a plain header. */
  onRequestDelete?: () => void;
  /** This branch's pull request, when it has one. Recolors the branch icon and
      makes the whole row open the PR panel on hover; absent (no PR, no `gh`,
      no GitHub) renders the plain grey branch icon this row has always shown. */
  pr?: PrInfo | null;
  /** The row is a workspace: clicking its name opens it, and only the chevron
      collapses it. Absent, the whole row collapses as it always has. */
  onOpen?: () => void;
  /** What its sessions are doing and how many there are, shown at the right
      while it is collapsed. */
  rollup?: WorkspaceRollup<RollupSession> | null;
  /** Collapsed over the session in view: drawn as that session's row would be. */
  current?: boolean;
}

/**
 * One row header under a split project group — the main folder or a worktree:
 * a collapse toggle, a "+" to start a session there, and (for removable
 * worktrees) a delete action surfaced two ways from a single definition:
 * right-click and a hover-revealed three-dot menu. Keeping the two menus off
 * one `actions` list is what keeps them from drifting apart.
 *
 * When the branch has a pull request, hovering anywhere on the row opens its
 * panel beside the sidebar.
 */
export function WorktreeSubGroupHeader({
  label,
  checkoutRef,
  collapsed,
  onToggleCollapsed,
  newSessionDirectory,
  machineId,
  machineLabel,
  worktreePath,
  worktreeBranch,
  empty = false,
  missing = false,
  onNavigate,
  onRequestDelete,
  pr,
  onOpen,
  rollup,
  current = false,
}: WorktreeSubGroupHeaderProps) {
  const actions: WorktreeAction[] = onRequestDelete
    ? [{ key: 'delete', icon: Trash2, label: 'Delete', onSelect: onRequestDelete }]
    : [];

  const { icon: prIcon, className: branchIconClassName } = prPresentation(pr);
  // A detached checkout is on a commit, so it gets the commit glyph, unless a
  // PR (found by its head commit) recolors the row.
  const BranchIcon = !pr && checkoutRef?.kind === 'detached' ? GitCommitHorizontal : prIcon;
  const refTitle = checkoutRef ? checkoutRefTag(checkoutRef)?.title : undefined;
  // One size for every state, PR or not. PR data lands a beat after the sidebar
  // first paints, so a size that depended on it would jog every branch row in
  // the list a second after load; only the glyph and colour may change.
  const branchIcon = <BranchIcon className={cn('h-3.5 w-3.5 shrink-0', branchIconClassName)} />;
  const newSessionTarget = newSessionDirectory
    ? newSessionHref({ directory: newSessionDirectory, machineId, worktreePath, worktreeBranch })
    : null;
  // An empty row with a "+" target starts a session on click instead.
  const startTarget = empty ? newSessionTarget : null;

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
          'group/label relative flex min-h-7 w-full select-none items-center gap-1 py-1 pl-3 pr-2',
          current && collapsed && 'rounded-md bg-foreground/[0.08] dark:bg-foreground/10',
        )}
      >
        <button
          type="button"
          onClick={startTarget ? () => onNavigate(startTarget) : (onOpen ?? onToggleCollapsed)}
          aria-expanded={startTarget || onOpen ? undefined : !collapsed}
          className={cn(
            'flex min-w-0 cursor-pointer items-center gap-1 text-left',
            // A workspace row's chevron is its own button, right after the name.
            !(onOpen && !startTarget) && 'flex-1',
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
          {!startTarget && !onOpen && chevron}
        </button>
        {!startTarget && onOpen && (
          <>
            <button
              type="button"
              onClick={onToggleCollapsed}
              aria-expanded={!collapsed}
              aria-label={collapsed ? `Expand ${label}` : `Collapse ${label}`}
              className="flex shrink-0 cursor-pointer items-center self-stretch"
            >
              {chevron}
            </button>
            {/* The rest of the row opens it too; the name is the keyboard's way. */}
            <span aria-hidden onClick={onOpen} className="flex-1 cursor-pointer self-stretch" />
          </>
        )}
        {collapsed && rollup && <WorkspaceRollupMark rollup={rollup} />}
        {actions.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                title="Worktree actions"
                aria-label="Worktree actions"
                className="shrink-0 rounded p-0.5 text-muted-foreground/50 opacity-0 transition-opacity hover:text-muted-foreground focus-visible:opacity-100 group-hover/label:opacity-100"
              >
                <MoreHorizontal className="h-3 w-3" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-32 font-mono text-xs">
              {actions.map(({ key, icon: Icon, label: actionLabel, onSelect }) => (
                <DropdownMenuItem key={key} className="text-xs" onSelect={onSelect}>
                  <Icon className="h-3 w-3" />
                  {actionLabel}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {newSessionTarget && (
          <NewSessionButton href={newSessionTarget} label={label} onNavigate={onNavigate} />
        )}
      </div>
    </PrHoverCard>
  );

  if (actions.length === 0) return header;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{header}</ContextMenuTrigger>
      <ContextMenuContent className="text-xs">
        {actions.map(({ key, icon: Icon, label: actionLabel, onSelect }) => (
          <ContextMenuItem key={key} className="text-xs" onSelect={onSelect}>
            <Icon className="h-3 w-3" />
            {actionLabel}
          </ContextMenuItem>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  );
}
