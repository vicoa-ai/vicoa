'use client';


import { ChevronDown } from 'lucide-react';

import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { TextSwap } from '@/components/ui/swap';
import { AGENT_CATALOG_FALLBACK, agentById, customAgentLabel } from '@/lib/agent-catalog';
import { ALL_AGENTS, togglePick, type AgentPick } from '@/lib/session-import';

const ITEM_CLASS = 'cursor-pointer text-xs';

export function agentLabelOf(agent: string): string {
  return agentById(AGENT_CATALOG_FALLBACK, agent)?.label ?? customAgentLabel(agent);
}

export function AgentPicker({
  agents,
  pick,
  onChange,
}: {
  agents: string[];
  pick: AgentPick;
  onChange: (next: AgentPick) => void;
}) {
  const picked = agents.filter((agent) => pick.has(agent));
  const only = picked.length === 1 ? picked[0] : null;
  const label = only
    ? agentLabelOf(only)
    : picked.length === 0
      ? 'All agents'
      : `${picked.length} agents`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        title={picked.length > 1 ? picked.map(agentLabelOf).join(', ') : undefined}
        className="-ml-1.5 flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-foreground outline-none transition-colors hover:bg-foreground/[0.06] focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-foreground/[0.08]"
      >
        {only && <AgentTypeIcon agentTypeName={only} size={14} whiteForOpenAI />}
        <TextSwap>{label}</TextSwap>
        <ChevronDown className="size-3.5 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48 text-xs">
        <DropdownMenuCheckboxItem
          checked={pick.size === 0}
          onCheckedChange={() => onChange(ALL_AGENTS)}
          className={ITEM_CLASS}
        >
          All agents
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        {agents.map((agent) => (
          <DropdownMenuCheckboxItem
            key={agent}
            checked={pick.has(agent)}
            onCheckedChange={() => onChange(togglePick(pick, agent, agents))}
            // Stays open, to tick more than one.
            onSelect={(event) => event.preventDefault()}
            className={ITEM_CLASS}
          >
            <AgentTypeIcon agentTypeName={agent} size={14} whiteForOpenAI />
            {agentLabelOf(agent)}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
