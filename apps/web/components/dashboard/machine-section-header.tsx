'use client';

import { ChevronRight, Server } from 'lucide-react';

import { cn } from '@/lib/utils';

/**
 * The header of one machine's section in the sidebar's Machines view: its
 * name, a mark only when it is offline (an online machine is the normal case
 * and needs none), and a collapse toggle, on a tinted, outlined band. The band
 * is what sets the machine apart from the project headers under it, so those
 * rows keep their usual place (no indent, no guide line).
 *
 * With `onDragStart` it is also the handle that drags the section into a new
 * place, as a project header is for its group.
 */
export function MachineSectionHeader({
  label,
  offline,
  collapsed,
  onToggle,
  onDragStart,
  onDragEnd,
}: {
  label: string;
  offline: boolean;
  collapsed: boolean;
  onToggle: () => void;
  onDragStart?: () => void;
  onDragEnd?: () => void;
}) {
  return (
    // pr-1.5 leaves the band as far from the sidebar's right edge as the list's
    // own pl-2 leaves it from the left.
    <div
      draggable={onDragStart !== undefined}
      onDragStart={
        onDragStart
          ? (event) => {
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('text/plain', label);
              onDragStart();
            }
          : undefined
      }
      onDragEnd={onDragEnd}
      className={cn('pr-1.5', onDragStart && 'cursor-grab active:cursor-grabbing')}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        // px-[7px] + the 1px border puts the icon where a project header's sits.
        // A visible outline and a fill that stays below a selected session's
        // (foreground/8, /10 in dark) even on hover, so the band never reads
        // as the open session.
        className="group/label flex w-full cursor-pointer items-center gap-1.5 rounded-md border border-foreground/15 bg-foreground/[0.03] px-[7px] py-1.5 text-left transition-colors hover:bg-foreground/[0.05] dark:bg-foreground/[0.04] dark:hover:bg-foreground/[0.06]"
      >
        <Server className="size-4 shrink-0 text-foreground/80" />
        <span className="truncate text-[0.8rem] font-normal text-foreground">{label}</span>
        {offline && (
          <span className="shrink-0 rounded border border-border/60 px-1 text-[9px] leading-4 text-muted-foreground/50">
            offline
          </span>
        )}
        <ChevronRight
          className={cn(
            'h-3 w-3 shrink-0 text-muted-foreground/50 transition-transform group-hover/label:text-muted-foreground',
            !collapsed && 'rotate-90',
          )}
        />
      </button>
    </div>
  );
}
