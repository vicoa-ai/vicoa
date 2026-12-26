'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { ArrowRight, Check, ChevronDown, Globe, HardDrive, Laptop, Link2, MessageSquarePlus, Mic, Monitor, Plus, Server, Smartphone, Square, X } from 'lucide-react';
import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { UsageRing } from '@/components/usage/usage-ring';
import { cn } from '@/lib/utils';
import type { DemoPr } from './live-demo/demo-state';
import { Code, PrMark } from './live-demo/parts';

const PILL = 'cursor-pointer rounded-full border border-border px-3 py-1 text-xs text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground';

/* Any machine, from any device ------------------------------------------------ */

const DEVICES = [
  { id: 'phone', label: 'iPhone', Icon: Smartphone },
  { id: 'web', label: 'Browser', Icon: Globe },
  { id: 'desktop', label: 'Desktop app', Icon: Monitor },
];
const MACHINES = [
  { id: 'laptop', label: 'MacBook', Icon: Laptop, agents: ['claude', 'codex'] },
  { id: 'mini', label: 'Mac mini', Icon: HardDrive, agents: ['opencode'] },
  { id: 'server', label: 'Linux server', Icon: Server, agents: ['claude', 'gemini', 'codex'] },
];
const ROW_Y = [16.7, 50, 83.3];

function MachinesDemo() {
  const [device, setDevice] = useState(0);
  const [machine, setMachine] = useState(2);
  const node = (picked: boolean) =>
    cn(
      'flex min-h-14 w-full cursor-pointer items-center gap-2.5 rounded-xl border px-3 text-left text-xs transition-[background-color,border-color] duration-300 sm:text-[13px]',
      picked ? 'border-sky-500/60 bg-sky-500/10' : 'border-border bg-background hover:border-foreground/25',
    );
  return (
    <div>
      <div className="grid grid-cols-[1fr_minmax(5rem,0.9fr)_1.15fr]">
        <div className="space-y-3">
          {DEVICES.map(({ id, label, Icon }, i) => (
            <button key={id} type="button" aria-pressed={device === i} onClick={() => setDevice(i)} className={node(device === i)}>
              <Icon className="size-4 shrink-0 text-muted-foreground" />
              {label}
            </button>
          ))}
        </div>
        <div className="relative">
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden className="absolute inset-0 h-full w-full" fill="none">
            {ROW_Y.map((y, i) => (
              <g key={y} strokeWidth="1.5" vectorEffect="non-scaling-stroke">
                <path d={`M0 ${y} C 25 ${y}, 25 50, 50 50`} vectorEffect="non-scaling-stroke" className={cn('transition-colors duration-300', device === i ? 'site-flow stroke-sky-500' : 'stroke-border')} />
                <path d={`M50 50 C 75 50, 75 ${y}, 100 ${y}`} vectorEffect="non-scaling-stroke" className={cn('transition-colors duration-300', machine === i ? 'site-flow stroke-sky-500' : 'stroke-border')} />
              </g>
            ))}
          </svg>
          <span className="absolute left-1/2 top-1/2 flex size-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-2xl border border-border bg-card shadow-lg">
            <Image src="/images/vicoa-light.webp" alt="Vicoa" width={32} height={32} />
          </span>
        </div>
        <div className="space-y-3">
          {MACHINES.map(({ id, label, Icon, agents }, i) => (
            <button key={id} type="button" aria-pressed={machine === i} onClick={() => setMachine(i)} className={node(machine === i)}>
              <Icon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{label}</span>
              <span className="hidden gap-1.5 sm:flex">
                {agents.map((agent) => <AgentTypeIcon key={agent} agentTypeName={agent} size={13} whiteForOpenAI />)}
              </span>
            </button>
          ))}
        </div>
      </div>
      <p key={`${device}-${machine}`} className="site-fade mt-5 text-center text-xs text-muted-foreground">
        {DEVICES[device].label} is steering {MACHINES[machine].agents.length === 1 ? 'an agent' : `${MACHINES[machine].agents.length} agents`} on the {MACHINES[machine].label}
      </p>
    </div>
  );
}

/* Each agent on its own worktree ------------------------------------------------ */

const LANES: { branch: string; agent: string; pr: DemoPr | null }[] = [
  { branch: 'faster-sync', agent: 'codex', pr: { number: 398, title: 'Speed up the first sync', state: 'merged' } },
  { branch: 'fix-reconnect', agent: 'opencode', pr: { number: 409, title: 'Reconnect after the laptop sleeps', state: 'open' } },
  { branch: 'quote-replies', agent: 'claude', pr: null },
  { branch: 'dark-code-blocks', agent: 'gemini', pr: null },
];

function WorktreesDemo() {
  const [count, setCount] = useState(3);
  return (
    <div className="flex h-full flex-col">
      <ol className="relative flex-1 space-y-2.5">
        <li className="flex h-8 items-center gap-2.5 text-xs">
          <span className="flex w-6 justify-center"><span className="size-2.5 rounded-full bg-foreground" /></span>
          main
        </li>
        {LANES.slice(0, count).map((lane, i) => (
          <li key={lane.branch} className="site-rise relative flex h-9 items-center gap-2.5 text-xs">
            <svg aria-hidden viewBox="0 0 24 46" className="absolute bottom-1/2 left-0 h-[46px] w-6 overflow-visible" fill="none">
              <path d={`M12 ${i === 0 ? 0 : -18} V 28 Q 12 46 24 46`} strokeWidth="1.5" className="stroke-foreground/30" />
            </svg>
            <span className="ml-6 flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-2">
              <PrMark pr={lane.pr} />
              <span className="flex-1 truncate">{lane.branch}</span>
              <AgentTypeIcon agentTypeName={lane.agent} size={13} whiteForOpenAI />
              {i >= 3 && (
                <button type="button" aria-label={`Remove ${lane.branch}`} onClick={() => setCount(i)} className="cursor-pointer text-muted-foreground hover:text-foreground">
                  <X className="size-3" />
                </button>
              )}
            </span>
          </li>
        ))}
      </ol>
      <button
        type="button"
        disabled={count === LANES.length}
        onClick={() => setCount(count + 1)}
        className={cn(PILL, 'mt-4 flex items-center gap-1.5 self-start disabled:cursor-default disabled:opacity-40')}
      >
        <Plus className="size-3" />
        Add an agent
      </button>
    </div>
  );
}

/* Point at the code --------------------------------------------------------------- */

const CODE = [
  'bool keepsStreak(Day day, Wallet wallet) {',
  '  if (day.completed) return true;',
  '  if (wallet.freezes == 0) return false;',
  '  wallet.spendFreeze(day);',
  '  return true;',
  '}',
];

function PointAtCodeDemo() {
  const [range, setRange] = useState<{ from: number; to: number } | null>({ from: 2, to: 3 });
  const [chip, setChip] = useState<string | null>(null);
  const dragging = useRef(false);
  const pointer = useRef('mouse');

  useEffect(() => {
    const stop = () => {
      dragging.current = false;
    };
    window.addEventListener('pointerup', stop);
    return () => window.removeEventListener('pointerup', stop);
  }, []);

  // A finger scrolls the page when it drags, so it picks the first and last line.
  const pickEnd = (i: number) =>
    setRange((r) => (r && r.from === r.to && r.from !== i ? { from: r.from, to: i } : { from: i, to: i }));

  const from = range ? Math.min(range.from, range.to) : -1;
  const to = range ? Math.max(range.from, range.to) : -1;
  const lines = from === to ? `line ${from + 1}` : `lines ${from + 1}-${to + 1}`;

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="overflow-hidden rounded-xl border border-border bg-background">
        <p className="border-b border-border px-3 py-2 text-xs text-muted-foreground">lib/streaks/streak.dart</p>
        <div className="site-mono select-none py-2 text-[11.5px] leading-6 sm:text-[12.5px]">
          {CODE.map((line, i) => (
            <button
              key={line}
              type="button"
              aria-pressed={i >= from && i <= to}
              onPointerDown={(e) => {
                pointer.current = e.pointerType;
                if (e.pointerType !== 'mouse') return;
                dragging.current = true;
                setRange({ from: i, to: i });
              }}
              onPointerEnter={() => dragging.current && setRange((r) => ({ from: r?.from ?? i, to: i }))}
              onClick={(e) => {
                const byKeyboard = e.detail === 0;
                if (byKeyboard || pointer.current !== 'mouse') pickEnd(i);
              }}
              className={cn('flex w-full cursor-pointer whitespace-pre text-left transition-colors', i >= from && i <= to ? 'bg-sky-500/18' : 'hover:bg-foreground/[0.04]')}
            >
              <span className="w-9 shrink-0 pr-3 text-right text-muted-foreground/45">{i + 1}</span>
              <span className="overflow-hidden"><Code code={line} /></span>
            </button>
          ))}
        </div>
      </div>
      <div className="mt-auto flex min-h-12 items-center gap-2 rounded-2xl border border-border/60 bg-composer px-3 py-2 text-xs">
        {chip ? (
          <>
            <span key={chip} className="site-pop flex items-center gap-1.5 rounded-lg bg-sky-500/15 px-2 py-1 text-sky-700 dark:text-sky-300">
              streak.dart {chip}
              <button type="button" aria-label="Remove the passage" onClick={() => setChip(null)} className="cursor-pointer opacity-70 hover:opacity-100"><X className="size-3" /></button>
            </span>
            <span className="truncate">Ask before spending one</span>
          </>
        ) : (
          <span className="text-muted-foreground">Pick the lines you mean</span>
        )}
        <button
          type="button"
          disabled={!range}
          onClick={() => setChip(lines)}
          className="ml-auto flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-foreground px-3 py-1.5 font-medium text-background transition-opacity hover:opacity-85"
        >
          <MessageSquarePlus className="size-3.5" />
          Add to chat
        </button>
      </div>
    </div>
  );
}

/* What's left of your plan ---------------------------------------------------------- */

const PLANS = [
  { agent: 'claude', name: 'Claude', plan: 'Max', limits: [{ name: '5-hour limit', used: 38, resets: 'Resets in 2h 14m' }, { name: 'Weekly limit', used: 61, resets: 'Resets on Monday' }] },
  { agent: 'codex', name: 'Codex', plan: 'Pro', limits: [{ name: '5-hour limit', used: 12, resets: 'Resets in 4h 5m' }, { name: 'Weekly limit', used: 74, resets: 'Resets on Thursday' }] },
];

function UsageDemo() {
  const [left, setLeft] = useState(true);
  return (
    <div>
      <div className="mb-4 inline-flex rounded-full bg-foreground/[0.06] p-0.5 text-xs">
        {[true, false].map((value) => (
          <button key={String(value)} type="button" aria-pressed={left === value} onClick={() => setLeft(value)} className={cn('cursor-pointer rounded-full px-3 py-1 transition-colors', left === value ? 'bg-foreground/12 text-foreground' : 'text-muted-foreground hover:text-foreground')}>
            {value ? 'Left' : 'Used'}
          </button>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {PLANS.map((p) => (
          <div key={p.agent} className="rounded-xl border border-border bg-background p-4">
            <p className="flex items-center gap-2 text-sm">
              <AgentTypeIcon agentTypeName={p.agent} size={15} whiteForOpenAI />
              {p.name}
              <span className="rounded bg-foreground/[0.07] px-1.5 text-[11px] leading-5 text-muted-foreground">{p.plan}</span>
            </p>
            <div className="mt-4 space-y-4">
              {p.limits.map((limit) => {
                const pct = left ? 100 - limit.used : limit.used;
                return (
                  <div key={limit.name} className="flex items-center gap-3 text-xs">
                    <UsageRing pct={pct} size={34} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{limit.name}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">{limit.resets}</span>
                    </span>
                    <span className="text-base tabular-nums">{pct}%</span>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-xl border border-border bg-background px-4 py-3 text-xs">
        <AgentTypeIcon agentTypeName="claude" size={14} />
        <span>Speed up the first sync</span>
        <span className="text-muted-foreground sm:ml-auto">Limit reached, continues at 4:05 PM</span>
      </div>
    </div>
  );
}

/* Talk instead of type ---------------------------------------------------------------- */

const SPOKEN = 'Run the tests again, and if they pass, open a pull request.'.split(' ');

function VoiceDemo() {
  const [words, setWords] = useState<number | null>(null);
  const listening = words !== null && words < SPOKEN.length;
  useEffect(() => {
    if (!listening) return;
    const timer = setTimeout(() => setWords((n) => (n ?? 0) + 1), 230);
    return () => clearTimeout(timer);
  }, [listening, words]);
  return (
    <div className="flex h-full flex-col items-center justify-center gap-5">
      <div aria-hidden className="flex h-10 items-center gap-1">
        {Array.from({ length: 21 }, (_, i) => (
          <span
            key={i}
            className={cn('w-1 origin-center rounded-full bg-sky-500 transition-[height,opacity] duration-300', listening ? 'site-voice' : 'h-1 opacity-40')}
            style={listening ? { height: 12 + ((i * 17) % 26), animationDelay: `${(i * 137) % 900}ms` } : undefined}
          />
        ))}
      </div>
      <p className="min-h-12 max-w-64 text-center text-sm leading-6">
        {words ? SPOKEN.slice(0, words).join(' ') : <span className="text-muted-foreground">Press the mic and say it</span>}
      </p>
      <button
        type="button"
        aria-label={listening ? 'Stop dictation' : 'Start dictation'}
        onClick={() => setWords(listening ? SPOKEN.length : 0)}
        className={cn('flex size-12 cursor-pointer items-center justify-center rounded-full transition-colors', listening ? 'bg-sky-500 text-white' : 'bg-foreground text-background hover:bg-foreground/85')}
      >
        {listening ? <Square className="size-4 fill-current" /> : <Mic className="size-5" />}
      </button>
    </div>
  );
}

/* Share ----------------------------------------------------------------------------------- */

const ROLES = ['Viewer', 'Commenter', 'Editor'];

function ShareDemo() {
  const [link, setLink] = useState(true);
  const [role, setRole] = useState(1);
  const [copied, setCopied] = useState(false);
  const id = useId();
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="rounded-xl border border-border bg-background p-4 text-[13px]">
      <p className="mb-4 font-medium">Share “Add streak freeze”</p>
      <div className="flex items-center gap-2.5">
        <span className="flex size-7 items-center justify-center rounded-full bg-teal-600 text-xs font-medium text-white">M</span>
        <span className="flex-1">maya@example.com</span>
        <button type="button" aria-label="Change the role" onClick={() => setRole((role + 1) % ROLES.length)} className="flex cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <span key={role} className="site-fade">{ROLES[role]}</span>
          <ChevronDown className="size-3" />
        </button>
      </div>
      <div className="mt-3 flex items-center gap-2.5">
        <span className="flex size-7 items-center justify-center rounded-full bg-foreground/[0.08]"><Link2 className="size-3.5" /></span>
        <span id={id} className="flex-1">Anyone with the link</span>
        <button type="button" role="switch" aria-checked={link} aria-labelledby={id} onClick={() => setLink(!link)} className={cn('flex h-5 w-9 cursor-pointer items-center rounded-full px-0.5 transition-colors duration-300', link ? 'bg-sky-500' : 'bg-foreground/20')}>
          <span className={cn('size-4 rounded-full bg-white shadow transition-transform duration-300', link && 'translate-x-4')} />
        </button>
      </div>
      <button type="button" disabled={!link} onClick={() => setCopied(true)} className="mt-4 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-full border border-border py-2 text-xs transition-[opacity,background-color] hover:bg-foreground/[0.05] disabled:cursor-default disabled:opacity-40">
        {copied ? <Check className="site-pop size-3.5" /> : <Link2 className="size-3.5" />}
        {copied ? 'Copied' : 'Copy link'}
      </button>
    </div>
  );
}

/* Your agents --------------------------------------------------------------------------------- */

const MARKS = ['Claude Code', 'Codex', 'OpenCode', 'Gemini', 'Cursor', 'Copilot', 'Kimi', 'Antigravity', 'Pi', 'Oh My Pi', 'Hermes'];

function AgentsDemo() {
  const [picked, setPicked] = useState(MARKS[0]);
  return (
    <div className="flex h-full flex-col justify-center">
      <div className="grid grid-cols-4 gap-2">
        {MARKS.map((name) => (
          <button
            key={name}
            type="button"
            aria-label={name}
            aria-pressed={picked === name}
            onClick={() => setPicked(name)}
            onPointerEnter={() => setPicked(name)}
            className={cn('flex aspect-[1.25] cursor-pointer items-center justify-center rounded-xl border transition-colors duration-200', picked === name ? 'border-foreground/30 bg-foreground/[0.08]' : 'border-border bg-background')}
          >
            <AgentTypeIcon agentTypeName={name} size={22} whiteForOpenAI />
          </button>
        ))}
        <Link href="/coding-agents" className="flex aspect-[1.25] items-center justify-center rounded-xl border border-border bg-background text-xs text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground">
          +30
        </Link>
      </div>
      <p className="mt-4 text-center text-xs text-muted-foreground">{picked}</p>
    </div>
  );
}

/* Grid ------------------------------------------------------------------------------------------ */

function Tile({ title, text, href, className, children }: { title: string; text: string; href?: string; className?: string; children: ReactNode }) {
  return (
    <article className={cn('site-reveal flex min-w-0 flex-col rounded-3xl border border-border bg-card p-5 sm:p-7', className)}>
      <div className="flex-1">{children}</div>
      <h3 className="mt-7 text-xl text-foreground sm:text-[1.4rem]">{title}</h3>
      <p className="mt-2 max-w-[56ch] text-[15px] leading-relaxed text-pretty text-muted-foreground">{text}</p>
      {href && (
        <Link href={href} className="group mt-3 inline-flex items-center gap-1.5 self-start text-sm text-foreground">
          See all agents
          <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" />
        </Link>
      )}
    </article>
  );
}

export function FeatureTiles() {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-6">
      <Tile className="lg:col-span-4" title="Any machine, from any device" text="Connect your Mac, Windows, Linux, or a remote server, and drive the agents on all of them from your phone, laptop, or the web. Your code stays on your own machines.">
        <MachinesDemo />
      </Tile>
      <Tile className="lg:col-span-2" title="Each agent on its own worktree" text="Agents working at the same time never touch each other’s files, and each worktree shows the state of its pull request.">
        <WorktreesDemo />
      </Tile>
      <Tile className="lg:col-span-3" title="Point at the code you mean" text="Browse files and diffs next to the chat. Select a few lines, add a comment, and they go straight into your next prompt.">
        <PointAtCodeDemo />
      </Tile>
      <Tile className="lg:col-span-3" title="Know what’s left of your plan" text="See the usage of every account and when each limit resets. Sessions that hit a limit can carry on by themselves once it does.">
        <UsageDemo />
      </Tile>
      <Tile className="lg:col-span-2" title="Bring your own agents" text="Use the subscriptions you already pay for. 40+ coding agents work, and any other ACP agent does too." href="/coding-agents">
        <AgentsDemo />
      </Tile>
      <Tile className="lg:col-span-2" title="Talk instead of type" text="Dictate from the mobile app when you’re away from a keyboard, and edit the text before it goes.">
        <VoiceDemo />
      </Tile>
      <Tile className="lg:col-span-2" title="Show someone the session" text="Share a session or a whole project by link, or invite people as viewers, commenters, or editors.">
        <ShareDemo />
      </Tile>
    </div>
  );
}
