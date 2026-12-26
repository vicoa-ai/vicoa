'use client';

import { useState } from 'react';
import Image from 'next/image';
import { Globe, HardDrive, Laptop, Monitor, Server, Smartphone, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { AgentId } from '../live-demo/demo-state';
import { AgentMark } from '../live-demo/parts';
import { useAutoplay } from './use-autoplay';

type Place = { label: string; Icon: LucideIcon; agents?: AgentId[] };

const DEVICES: (Place & { from: string })[] = [
  { label: 'iPhone', Icon: Smartphone, from: 'your iPhone' },
  { label: 'Browser', Icon: Globe, from: 'the browser' },
  { label: 'Desktop app', Icon: Monitor, from: 'the desktop app' },
];
const MACHINES: (Place & { agents: AgentId[] })[] = [
  { label: 'MacBook', Icon: Laptop, agents: ['claude', 'codex'] },
  { label: 'Mac mini', Icon: HardDrive, agents: ['opencode'] },
  { label: 'Linux server', Icon: Server, agents: ['claude', 'gemini', 'codex'] },
];
/** The middle of each button, down the height of the three. */
const ROW_Y = [11.8, 50, 88.2];

function Places({ places, picked, onPick }: { places: Place[]; picked: number; onPick: (index: number) => void }) {
  return (
    <div className="flex flex-col justify-between">
      {places.map(({ label, Icon, agents }, i) => (
        <button
          key={label}
          type="button"
          aria-pressed={picked === i}
          onClick={() => onPick(i)}
          className={cn(
            'dark flex h-14 w-full cursor-pointer items-center gap-1.5 rounded-2xl border px-2.5 text-left text-xs backdrop-blur-md transition-[background-color,border-color,color,box-shadow] duration-500 min-[400px]:gap-2 min-[400px]:text-[13px] sm:h-[4.25rem] sm:gap-3 sm:px-4.5 sm:text-[15px]',
            picked === i
              ? 'border-white bg-white text-slate-950 shadow-[0_18px_40px_-12px_rgb(5_15_45/0.6)]'
              : 'border-white/20 bg-[#0a1a42]/45 text-white hover:bg-[#0a1a42]/65',
          )}
        >
          <Icon className="size-4 shrink-0 opacity-70 sm:size-[18px]" strokeWidth={1.7} />
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {agents && (
            <span className={cn('hidden gap-1.5 rounded-full px-2 py-1 transition-colors duration-500 @2xl:flex', picked === i && 'bg-slate-950')}>
              {agents.map((agent) => <AgentMark key={agent} agent={agent} size={13} />)}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

/** Whatever is in your hand, to whichever machine the agents run on. */
export function MachinesVisual() {
  const [device, setDevice] = useState(0);
  const [machine, setMachine] = useState(2);
  const { show } = useAutoplay<HTMLDivElement>(2800, () => {
    setDevice((device + 1) % DEVICES.length);
    setMachine((machine + 2) % MACHINES.length);
  });
  const line = (picked: boolean) => cn('transition-[stroke] duration-500', picked ? 'site-flow stroke-white' : 'stroke-white/30');
  const { label, agents } = MACHINES[machine];
  return (
    <div {...show} className="absolute inset-0 flex flex-col justify-center gap-8 px-4 sm:gap-10 sm:px-10">
      <div className="grid h-60 grid-cols-[minmax(0,1fr)_4rem_minmax(0,1fr)] sm:h-72 sm:grid-cols-[minmax(0,0.9fr)_minmax(6rem,0.62fr)_minmax(0,1.1fr)]">
        <Places places={DEVICES} picked={device} onPick={setDevice} />
        <div className="relative">
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden className="absolute inset-0 h-full w-full" fill="none" strokeWidth="2">
            {ROW_Y.map((y, i) => (
              <g key={y}>
                <path d={`M0 ${y} C 28 ${y}, 22 50, 50 50`} vectorEffect="non-scaling-stroke" className={line(device === i)} />
                <path d={`M50 50 C 78 50, 72 ${y}, 100 ${y}`} vectorEffect="non-scaling-stroke" className={line(machine === i)} />
              </g>
            ))}
          </svg>
          <span className="absolute left-1/2 top-1/2 flex size-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-2xl bg-white shadow-[0_0_0_6px_rgb(255_255_255/0.16),0_20px_50px_-8px_rgb(5_15_45/0.7)] sm:size-[4.5rem] sm:rounded-[1.4rem]">
            <Image src="/images/vicoa-light.webp" alt="Vicoa" width={42} height={42} className="size-7 sm:size-[42px]" />
          </span>
        </div>
        <Places places={MACHINES} picked={machine} onPick={setMachine} />
      </div>
      <p key={`${device}-${machine}`} className="site-fade mx-auto rounded-full bg-[#0a1a42]/55 px-3 py-2 text-center text-xs text-white backdrop-blur-md sm:px-4 sm:text-sm">
        {agents.length === 1 ? 'One agent' : `${agents.length} agents`} on the {label}, from {DEVICES[device].from}
      </p>
    </div>
  );
}
