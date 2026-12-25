'use client';

import { useState, type MouseEvent, type PointerEvent, type ReactElement } from 'react';
import { AtSign, ChevronRight, Copy, Download, ExternalLink, GitCompareArrows, SquarePlus } from 'lucide-react';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { toast } from '@/lib/toast';
import { OpenAppIcon } from './open-in-app-icons';
import { absolutePath } from './tree';
import { useOpenIn } from './use-open-in';

export interface TreeTarget {
  /** Project-relative. */
  path: string;
  isDir: boolean;
}

export interface FileTreeMenuProps {
  machineId: string | null;
  cwd: string | null;
  /** Project-relative path → git status letter: these offer "View changes". */
  statuses: ReadonlyMap<string, string>;
  onOpenInNewTab: (path: string) => void;
  onViewChanges: (path: string) => void;
  onAddToChat: (target: TreeTarget) => void;
  onDownload: (path: string) => void;
  /** The scrolling list of rows, given the path of the row the menu is open for. */
  children: (menuPath: string | null) => ReactElement;
}

function targetAt(node: EventTarget): TreeTarget | null {
  const row = node instanceof Element ? node.closest<HTMLElement>('[data-tree-path]') : null;
  const path = row?.dataset.treePath;
  return path ? { path, isDir: row?.dataset.treeType === 'dir' } : null;
}

async function copyText(text: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`Copied ${what}`);
  } catch {
    // The clipboard says only that it refused (no permission, page not focused).
    toast.error(`Couldn't copy ${what}`);
  }
}

const ITEM = 'text-xs';
const ICON = 'h-3 w-3 text-muted-foreground';

/** Right click (or a long press) on a row of the file tree: one menu for the
 *  whole list, since a folder can hold thousands of rows. */
export function FileTreeMenu({
  machineId,
  cwd,
  statuses,
  onOpenInNewTab,
  onViewChanges,
  onAddToChat,
  onDownload,
  children,
}: FileTreeMenuProps) {
  const [target, setTarget] = useState<TreeTarget | null>(null);
  const [open, setOpen] = useState(false);
  const status = target ? statuses.get(target.path) : undefined;
  return (
    <ContextMenu onOpenChange={setOpen}>
      <ContextMenuTrigger
        asChild
        onContextMenu={(event: MouseEvent) => {
          const next = targetAt(event.target);
          // Radix keeps the menu shut when the event is prevented.
          if (next) setTarget(next);
          else event.preventDefault();
        }}
        onPointerDown={(event: PointerEvent) => {
          // A long press opens the menu with no contextmenu event before it.
          if (event.pointerType !== 'mouse') setTarget(targetAt(event.target));
        }}
      >
        {children(open && target ? target.path : null)}
      </ContextMenuTrigger>
      {target && (
        <ContextMenuContent className="min-w-[11rem] font-mono">
          {!target.isDir && (
            <>
              <ContextMenuItem className={ITEM} onSelect={() => onOpenInNewTab(target.path)}>
                <SquarePlus className={ICON} />
                Open in new tab
              </ContextMenuItem>
              {status !== undefined && (
                <ContextMenuItem className={ITEM} onSelect={() => onViewChanges(target.path)}>
                  <GitCompareArrows className={ICON} />
                  View changes
                </ContextMenuItem>
              )}
            </>
          )}
          <OpenInSub machineId={machineId} cwd={cwd} target={target} />
          <ContextMenuItem className={ITEM} onSelect={() => onAddToChat(target)}>
            <AtSign className={ICON} />
            Add to chat
          </ContextMenuItem>
          <ContextMenuSeparator />
          {cwd && (
            <ContextMenuItem
              className={ITEM}
              onSelect={() => void copyText(absolutePath(cwd, target.path), 'path')}
            >
              <Copy className={ICON} />
              Copy path
            </ContextMenuItem>
          )}
          <ContextMenuItem className={ITEM} onSelect={() => void copyText(target.path, 'relative path')}>
            <Copy className={ICON} />
            Copy relative path
          </ContextMenuItem>
          {!target.isDir && (
            <ContextMenuItem className={ITEM} onSelect={() => onDownload(target.path)}>
              <Download className={ICON} />
              Download
            </ContextMenuItem>
          )}
        </ContextMenuContent>
      )}
    </ContextMenu>
  );
}

function OpenInSub({
  machineId,
  cwd,
  target,
}: {
  machineId: string | null;
  cwd: string | null;
  target: TreeTarget;
}) {
  const { groups, ready, openWith } = useOpenIn({ machineId, cwd, path: target.path, isDir: target.isDir });
  if (!ready) return null;
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger className={ITEM}>
        <ExternalLink className={ICON} />
        Open in
        <ChevronRight className="ml-auto h-3 w-3" />
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="font-mono">
        {groups.flatMap((group, index) => [
          ...(index > 0 ? [<ContextMenuSeparator key={`sep-${group.kind}`} />] : []),
          ...group.apps.map((app) => (
            <ContextMenuItem key={app.id} className={ITEM} onSelect={() => openWith(app.id)}>
              <OpenAppIcon app={app} />
              {app.label}
            </ContextMenuItem>
          )),
        ])}
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}
