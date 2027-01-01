'use client';

import { useState } from 'react';
import type { ChangesView } from '@/lib/workspace/git-view';
import { PickerButton, SearchPicker } from './search-picker';

const SCOPES: ReadonlyArray<{ id: ChangesView; label: string }> = [
  { id: 'uncommitted', label: 'Uncommitted' },
  { id: 'branch', label: 'Branch' },
];

export type DiffScope = 'uncommitted' | 'unstaged';
const DIFF_SCOPES: ReadonlyArray<{ id: DiffScope; label: string }> = [
  { id: 'uncommitted', label: 'Uncommitted' },
  { id: 'unstaged', label: 'Unstaged' },
];

export function ScopeMenu({ view, onChange }: { view: ChangesView; onChange: (view: ChangesView) => void }) {
  return <ScopePicker scopes={SCOPES} picked={view} onChange={onChange} />;
}

/** Which changes to one file its diff shows. */
export function DiffScopeMenu({ scope, onChange }: { scope: DiffScope; onChange: (scope: DiffScope) => void }) {
  return <ScopePicker scopes={DIFF_SCOPES} picked={scope} onChange={onChange} />;
}

function ScopePicker<Id extends string>({
  scopes,
  picked,
  onChange,
}: {
  scopes: ReadonlyArray<{ id: Id; label: string }>;
  picked: Id;
  onChange: (id: Id) => void;
}) {
  const [open, setOpen] = useState(false);
  const label = scopes.find((scope) => scope.id === picked)?.label;
  return (
    <SearchPicker
      open={open}
      onOpenChange={setOpen}
      groups={[{ items: [...scopes] }]}
      selected={picked}
      onSelect={(id) => {
        const scope = scopes.find((s) => s.id === id);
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
