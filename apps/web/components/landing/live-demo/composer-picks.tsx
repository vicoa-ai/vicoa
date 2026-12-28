'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Plus, Zap } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DEMO_MODELS } from './demo-content';
import { AGENT_NAMES, AGENTS, type AgentId } from './demo-state';
import { AgentMark } from './parts';

const EFFORTS = ['Low', 'Medium', 'High'] as const;
const HOVER = 'cursor-pointer transition-colors hover:bg-foreground/[0.06] dark:hover:bg-foreground/10';

function Choices({ label, options, picked, onPick, className }: {
  label: string;
  options: readonly string[];
  picked: string;
  onPick: (option: string) => void;
  className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn('p-1', className)}>
      <p className="px-2.5 pb-1 pt-2 text-[11px] text-muted-foreground/60">{label}</p>
      {options.map((option) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={option === picked}
          onClick={() => onPick(option)}
          className={cn('flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left', HOVER)}
        >
          <span className="flex-1 truncate">{option}</span>
          {option === picked && <Check className="size-3.5" />}
        </button>
      ))}
    </div>
  );
}

export function ComposerPicks({ agent, onAgent }: { agent: AgentId; onAgent: (agent: AgentId) => void }) {
  const rootRef = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [models, setModels] = useState<Partial<Record<AgentId, string>>>({});
  const [effort, setEffort] = useState<string>('High');
  const model = models[agent] ?? DEMO_MODELS[agent][0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!(e.target instanceof Node && rootRef.current?.contains(e.target))) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <span className="flex min-w-0 items-center gap-1 text-xs">
      <Plus aria-hidden className="mx-1 size-4" />
      <span ref={rootRef} className="relative min-w-0">
        <button
          type="button"
          title="Agent, model and effort"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={cn('flex max-w-full items-center gap-1.5 rounded-md px-2 py-1 text-foreground/85', HOVER, open && 'bg-foreground/[0.06] dark:bg-foreground/10')}
        >
          <AgentMark agent={agent} size={12} />
          <span className="truncate">{model}</span>
          <span className="text-muted-foreground">{effort}</span>
          <ChevronDown className="size-3 text-muted-foreground" />
        </button>
        {open && (
          <div className="site-pop absolute bottom-full left-0 z-20 mb-1.5 w-72 origin-bottom-left rounded-lg border border-menu-border bg-menu text-menu-foreground shadow-xl">
            <div role="tablist" aria-label="Agent" className="flex gap-1 border-b border-foreground/[0.07] p-1">
              {AGENTS.map((id) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={id === agent}
                  aria-label={AGENT_NAMES[id]}
                  title={AGENT_NAMES[id]}
                  onClick={() => onAgent(id)}
                  className={cn('grid h-7 w-8 place-items-center rounded', HOVER, id === agent ? 'bg-foreground/[0.08] dark:bg-foreground/10' : 'opacity-70 hover:opacity-100')}
                >
                  <AgentMark agent={id} size={14} />
                </button>
              ))}
            </div>
            <div className="flex">
              <Choices label={AGENT_NAMES[agent]} options={DEMO_MODELS[agent]} picked={model} onPick={(next) => setModels({ ...models, [agent]: next })} className="flex-1" />
              <Choices label="Effort" options={EFFORTS} picked={effort} onPick={setEffort} className="w-28 border-l border-foreground/[0.07]" />
            </div>
          </div>
        )}
      </span>
      <span className="flex items-center gap-1.5 px-2 py-1 text-foreground/85"><Zap className="size-3.5" />Auto mode</span>
    </span>
  );
}
