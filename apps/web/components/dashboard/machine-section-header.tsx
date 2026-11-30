'use client';

import { ChevronRight, Monitor } from 'lucide-react';

import { cn } from '@/lib/utils';

/**
 * The header of one machine's section in the sidebar's Machines view: its
 * name, a mark only when it is offline (an online machine is the normal case
 * and needs none), how many sessions are listed under it, and a collapse
 * toggle.
 */
export function MachineSectionHeader({
  label,
  offline,
  count,
  collapsed,
  onToggle,
}: {
  label: string;
  offline: boolean;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={!collapsed}
      className="group/label flex w-full cursor-pointer items-center gap-1.5 px-2 py-1 text-left"
    >
      <Monitor className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate text-[0.8rem] font-normal text-muted-foreground">{label}</span>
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
      <span className="ml-auto shrink-0 text-[10px] text-muted-foreground/50">{count}</span>
    </button>
  );
}
