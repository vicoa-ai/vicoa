'use client';

import { useEffect, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react';
import { Check, ChevronDown, Loader2, Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { filterGroups, type PickerGroup } from './search-picker-filter';

/** The one trigger for every picker in the toolbar, so they look the same. */
export function PickerButton({ className, children, ...props }: ComponentProps<'button'>) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        'flex min-w-0 cursor-pointer items-center gap-1.5 rounded px-1.5 py-1 text-xs text-foreground hover:bg-muted data-[state=open]:bg-muted',
        className,
      )}
    >
      {children}
      <ChevronDown className="h-3 w-3 flex-shrink-0 text-muted-foreground" />
    </button>
  );
}

export function SearchPicker({
  open,
  onOpenChange,
  trigger,
  groups,
  selected,
  onSelect,
  loading = false,
  error = null,
  search,
  emptyText,
  align = 'start',
  className,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactNode;
  groups: PickerGroup[];
  selected: string | null;
  onSelect: (id: string) => void;
  loading?: boolean;
  error?: string | null;
  /** Without one there is no search field. Decided before the list is in, so
   *  typing can start as the menu opens. */
  search?: string;
  emptyText: string;
  align?: 'start' | 'end';
  className?: string;
}) {
  const [query, setQuery] = useState('');
  const [marked, setMarked] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const total = groups.reduce((n, group) => n + group.items.length, 0);

  const shown = useMemo(() => filterGroups(groups, query), [groups, query]);
  const rows = useMemo(() => shown.flatMap((group) => group.items), [shown]);
  const current = rows.some((row) => row.id === marked) ? marked : (rows[0]?.id ?? null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setMarked(selected);
    // Only as it opens: the selection changes as it closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (!open || current === null) return;
    listRef.current?.querySelector(`[data-row="${CSS.escape(current)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, current, total]);

  const pick = (id: string) => {
    onOpenChange(false);
    onSelect(id);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (rows.length === 0) return;
      const at = rows.findIndex((row) => row.id === current);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setMarked(rows[(at + step + rows.length) % rows.length].id);
    } else if (event.key === 'Enter' && current !== null) {
      event.preventDefault();
      pick(current);
    }
  };

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        ref={contentRef}
        align={align}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onOpenAutoFocus={(event) => {
          // The search field when there is one, else the menu itself, never
          // the first row: Enter there would click it over the marked row.
          event.preventDefault();
          const field = contentRef.current?.querySelector('input');
          (field ?? contentRef.current)?.focus();
        }}
        className={cn(
          'w-72 max-w-[calc(100vw-1rem)] space-y-1 bg-menu p-1 text-menu-foreground',
          className,
        )}
      >
        {search && (
          <div className="flex items-center gap-2 rounded-md bg-foreground/5 px-2">
            <Search className="h-3 w-3 flex-shrink-0 text-muted-foreground" />
            <Input
              value={query}
              placeholder={search}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(event) => {
                setQuery(event.target.value);
                setMarked(null);
              }}
              className="h-8 border-0 bg-transparent px-0 text-xs shadow-none placeholder:text-muted-foreground/50 focus-visible:border-0 focus-visible:ring-0 md:text-xs"
            />
          </div>
        )}
        {error !== null ? (
          <div className="px-2 py-2 text-xs text-muted-foreground">{error}</div>
        ) : loading && total === 0 ? (
          <div className="flex items-center justify-center py-3 text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          </div>
        ) : rows.length === 0 ? (
          <div className="px-2 py-2 text-xs text-muted-foreground">{emptyText}</div>
        ) : (
          <div ref={listRef} role="listbox" className="custom-scrollbar max-h-72 overflow-y-auto">
            {shown.map((group, index) => (
              <div key={group.label ?? index}>
                {group.label && (
                  <div className="px-2 pb-1 pt-1.5 text-[0.8rem] font-normal text-muted-foreground">{group.label}</div>
                )}
                {group.items.map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    data-row={row.id}
                    aria-selected={row.id === selected}
                    title={row.title}
                    onClick={() => pick(row.id)}
                    onMouseMove={() => {
                      if (row.id !== current) setMarked(row.id);
                    }}
                    className={cn(
                      'flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs',
                      row.id === current && 'bg-foreground/[0.06] dark:bg-foreground/10',
                    )}
                  >
                    <span className="min-w-0 truncate">{row.label}</span>
                    <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">{row.detail}</span>
                    {row.trailing}
                    <Check className={cn('h-3 w-3 flex-shrink-0', row.id !== selected && 'invisible')} />
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
