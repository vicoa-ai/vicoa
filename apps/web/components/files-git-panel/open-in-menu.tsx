'use client';

import type { ComponentType, ReactNode } from 'react';
import { ChevronDown, ChevronRight, ExternalLink } from 'lucide-react';
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { DROPDOWN_SUB_TRIGGER_CLASS } from '@/components/dashboard/session-actions-menu';
import { rememberOpenApp, useLastOpenApp } from './last-open-app';
import { openActionLabel, primaryOpenApp, type OpenAppGroup } from './open-in-apps';
import { OpenAppIcon } from './open-in-app-icons';
import { TipButton } from './panel-parts';
import { useOpenIn, type OpenInTarget } from './use-open-in';

/**
 * "Open in Finder / VS Code / Ghostty…" for a project path.
 *
 * The files live on the session's machine, not in the browser, so both halves
 * are daemon RPCs: `list-open-apps` reports what is actually installed *there*
 * (so a Linux machine offers Konsole and a Mac offers Finder, with no
 * platform branching here), and `open-path` launches it. The client never
 * sends a command — only an app id the daemon looks up in its own catalog.
 *
 * Every presentation renders nothing when the machine can't be reached or its
 * daemon predates the `open-in` RPCs, so an old daemon shows no dead affordance.
 */

export type { OpenInTarget } from './use-open-in';

interface MenuParts {
  Item: ComponentType<{ className?: string; onSelect?: () => void; children?: ReactNode }>;
  Separator: ComponentType;
  itemClass: string;
}

const DROPDOWN_PARTS: MenuParts = {
  Item: DropdownMenuItem,
  Separator: DropdownMenuSeparator,
  itemClass: 'cursor-pointer gap-2.5 px-2 py-1 text-xs',
};
const CONTEXT_PARTS: MenuParts = { Item: ContextMenuItem, Separator: ContextMenuSeparator, itemClass: 'text-xs' };

function OpenInRows({
  groups,
  openWith,
  parts: { Item, Separator, itemClass },
}: {
  groups: OpenAppGroup[];
  openWith: (appId: string) => void;
  parts: MenuParts;
}) {
  return groups.flatMap((group, index) => [
    ...(index > 0 ? [<Separator key={`sep-${group.kind}`} />] : []),
    ...group.apps.map((app) => (
      <Item key={app.id} className={itemClass} onSelect={() => openWith(app.id)}>
        <OpenAppIcon app={app} />
        {app.label}
      </Item>
    )),
  ]);
}

/** The open file's "Open in": the last used app's own icon opens the file
 *  there at once, the arrow beside it lists every app. */
export function OpenInMenu(target: OpenInTarget) {
  const { apps, groups, ready, openWith } = useOpenIn(target, rememberOpenApp);
  const primary = primaryOpenApp(apps, useLastOpenApp());

  if (!ready || !primary) return null;

  return (
    <div className="flex items-center rounded hover:bg-foreground/[0.05] has-[[data-state=open]]:bg-foreground/[0.05]">
      <TipButton label={openActionLabel(primary)} extraClass="rounded-r-none" onClick={() => openWith(primary.id)}>
        <OpenAppIcon app={primary} />
      </TipButton>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="Open in another app"
            className="inline-flex h-6 w-4 cursor-pointer items-center justify-center rounded-r text-muted-foreground hover:bg-muted hover:text-foreground data-[state=open]:text-foreground"
          >
            <ChevronDown className="h-3 w-3" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[8.5rem] font-mono">
          <OpenInRows groups={groups} openWith={openWith} parts={DROPDOWN_PARTS} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/**
 * "Open in ▸" as a submenu, for nesting inside the session's three-dot menu —
 * the project directory is a session-level target, so it belongs with the rest
 * of the session's actions rather than in a second menu next door.
 *
 * Must be rendered inside a `DropdownMenuContent`. `separatorBefore`
 * draws the line above it here rather than in the parent, so when there is
 * nothing to open the path with, no stray separator is left behind.
 */
export function OpenInSubMenu({
  machineId,
  cwd,
  path = '',
  separatorBefore = false,
}: OpenInTarget & { separatorBefore?: boolean }) {
  const { groups, ready, openWith } = useOpenIn({ machineId, cwd, path });

  if (!ready) return null;

  return (
    <>
      {separatorBefore && <DropdownMenuSeparator />}
      <DropdownMenuSub>
        <DropdownMenuSubTrigger className={DROPDOWN_SUB_TRIGGER_CLASS}>
          <ExternalLink />
          Open in
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="min-w-[8.5rem] font-mono">
          <OpenInRows groups={groups} openWith={openWith} parts={DROPDOWN_PARTS} />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </>
  );
}

export function OpenInContextSubMenu(target: OpenInTarget) {
  const { groups, ready, openWith } = useOpenIn(target);
  if (!ready) return null;
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger className="text-xs">
        <ExternalLink className="h-3 w-3 text-muted-foreground" />
        Open in
        <ChevronRight className="ml-auto h-3 w-3" />
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="font-mono">
        <OpenInRows groups={groups} openWith={openWith} parts={CONTEXT_PARTS} />
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}
