'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Search } from 'lucide-react';

import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { AcpCatalogEntry, AgentCatalog } from '@/lib/agent-catalog';
import type { MachineSummary } from '@/lib/backend-api';
import { machineDisplayName } from '@/lib/machine-display';
import { openExternalUrl } from '@/lib/open-external';
import { addableProviders } from '@/lib/provider-settings';

const CUSTOM_AGENTS_GUIDE_URL = 'https://vicoa.ai/docs/agents/custom-agents';

/**
 * The catalog of agents a machine doesn't have in its config yet, each with
 * Add. Render it only while it is open, which is what clears the search.
 */
export function AddProviderDialog({
  catalog,
  machine,
  onAdd,
  onAdded,
  onClose,
}: {
  catalog: AgentCatalog;
  machine: MachineSummary;
  /** Resolves to whether the provider was added; the caller reports a failure. */
  onAdd: (entry: AcpCatalogEntry) => Promise<boolean>;
  onAdded: (entry: AcpCatalogEntry) => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState('');
  const [addingId, setAddingId] = useState<string | null>(null);
  const addable = useMemo(() => addableProviders(catalog, machine, search), [catalog, machine, search]);

  // An add can outlive the dialog. Going to the new provider's page then would
  // pull the user off whatever they went back to.
  const openRef = useRef(false);
  useEffect(() => {
    openRef.current = true;
    return () => {
      openRef.current = false;
    };
  }, []);

  const add = async (entry: AcpCatalogEntry) => {
    setAddingId(entry.id);
    const added = await onAdd(entry);
    if (!openRef.current) return;
    setAddingId(null);
    if (added) onAdded(entry);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="grid-cols-[minmax(0,1fr)] font-mono">
        <DialogHeader>
          <DialogTitle>Add provider</DialogTitle>
          <DialogDescription>Pick an agent to add to {machineDisplayName(machine)}.</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-3 border-b border-border/60">
          <Search className="mx-px h-4 w-4 shrink-0 text-muted-foreground/70" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search"
            aria-label="Search providers"
            className="h-10 min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground/60"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
        </div>
        {/* A fixed height, so the dialog doesn't jump while the search narrows the list.
            It runs to the dialog's edges, which keeps the scrollbar clear of the buttons. */}
        <div className="custom-scrollbar -mx-6 -mb-6 -mt-4 h-[min(27.5rem,55vh)] overflow-y-auto px-6 py-2">
          {addable.map((entry) => (
            <div key={entry.id} className="flex items-center gap-3 py-2.5">
              <AgentTypeIcon agentTypeName={entry.id} size={18} whiteForOpenAI />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] text-foreground">{entry.label}</div>
                <div className="mt-0.5 truncate text-xs text-muted-foreground" title={entry.description}>
                  {entry.description}
                </div>
              </div>
              <Button
                variant="soft"
                size="sm"
                className="w-16 cursor-pointer rounded-lg px-0 text-[13px]"
                aria-label={`Add ${entry.label}`}
                disabled={addingId !== null}
                onClick={() => void add(entry)}
              >
                {addingId === entry.id ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Add'}
              </Button>
            </div>
          ))}
          {addable.length === 0 && (
            <div className="py-3 text-xs text-muted-foreground">
              {search.trim() ? 'No matches.' : 'Nothing left to add here.'}{' '}
              <button
                type="button"
                onClick={() => openExternalUrl(CUSTOM_AGENTS_GUIDE_URL)}
                className="cursor-pointer underline underline-offset-4 transition-colors hover:text-foreground"
              >
                Add any ACP agent by hand
              </button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
