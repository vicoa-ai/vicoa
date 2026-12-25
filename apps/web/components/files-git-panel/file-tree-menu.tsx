'use client';

import { useState, type MouseEvent, type PointerEvent, type ReactElement } from 'react';
import { AtSign, Copy, Download, GitCompareArrows, SquarePlus } from 'lucide-react';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { copyText } from '@/lib/copy-text';
import { OpenInContextSubMenu } from './open-in-menu';
import { absolutePath } from './tree';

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
          <OpenInContextSubMenu machineId={machineId} cwd={cwd} path={target.path} isDir={target.isDir} />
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
