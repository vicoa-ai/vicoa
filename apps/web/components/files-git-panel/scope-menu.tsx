'use client';

import { useState } from 'react';
import type { ChangesView } from '@/lib/workspace/git-view';
import { PickerButton, SearchPicker } from './search-picker';

const SCOPES: ReadonlyArray<{ id: ChangesView; label: string }> = [
  { id: 'uncommitted', label: 'Uncommitted' },
  { id: 'branch', label: 'Branch' },
];
const GROUPS = [{ items: [...SCOPES] }];

export function ScopeMenu({ view, onChange }: { view: ChangesView; onChange: (view: ChangesView) => void }) {
  const [open, setOpen] = useState(false);
  const label = SCOPES.find((scope) => scope.id === view)?.label;
  return (
    <SearchPicker
      open={open}
      onOpenChange={setOpen}
      groups={GROUPS}
      selected={view}
      onSelect={(id) => {
        const scope = SCOPES.find((s) => s.id === id);
        if (scope) onChange(scope.id);
      }}
      emptyText=""
      className="w-40"
      trigger={
        <PickerButton aria-label={`Showing: ${label}`} className="flex-shrink-0">
          {label}
        </PickerButton>
      }
    />
  );
}
