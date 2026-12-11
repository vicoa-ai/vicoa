'use client';

import { Check, Columns3, List } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { TaskViewMode } from './task-views';

/** List or Board: the button names the mode in use, the menu switches it. The
 *  Tasks page and a session workspace's Tasks tab both draw it. */
export function TaskViewModeMenu({
  mode,
  onChange,
  variant = 'outline',
}: {
  mode: TaskViewMode;
  onChange: (mode: TaskViewMode) => void;
  variant?: 'outline' | 'subtle';
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant={variant} size="sm" className="h-7 gap-1.5 text-xs">
          {mode === 'board' ? <Columns3 className="size-3.5" /> : <List className="size-3.5" />}
          <span className="hidden md:inline">{mode === 'board' ? 'Board' : 'List'}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-32 text-xs">
        <DropdownMenuItem onSelect={() => onChange('list')}>
          <List className="mr-2 size-3.5" />
          List
          {mode === 'list' && <Check className="ml-auto h-3 w-3" />}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onChange('board')}>
          <Columns3 className="mr-2 size-3.5" />
          Board
          {mode === 'board' && <Check className="ml-auto h-3 w-3" />}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
