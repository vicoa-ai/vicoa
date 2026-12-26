'use client';

import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, Check, ChevronRight, Eye, Pencil, Search, SquareTerminal } from 'lucide-react';
import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import { cn } from '@/lib/utils';
import {
  type AgentId,
  type DemoDiff,
  type DemoItem,
  type DemoSession,
  type SessionStatus,
  type TaskStatus,
  type ToolName,
} from './demo-state';

/** Pace of the typed follow-up, and of a reply filling in. */
export const KEY_MS = 28;
const WORD_MS = 36;

export function AgentMark({ agent, size = 13, dim = false }: { agent: AgentId; size?: number; dim?: boolean }) {
  return <AgentTypeIcon agentTypeName={agent} size={size} whiteForOpenAI className={cn('shrink-0', dim && 'opacity-60')} />;
}

/** The right end of a session row: working, waiting for you, or when it last ran. */
export function StatusMark({ status, time }: { status: SessionStatus; time: string }) {
  if (status === 'working') {
    return (
      <span className="flex text-muted-foreground" aria-label="Working">
        <WorkingSpinner size={12} />
      </span>
    );
  }
  if (status === 'needs-you') return <span className="site-ping size-2 rounded-full bg-sky-400" aria-label="Awaiting input" />;
  return <span className="text-[10px] text-muted-foreground">{time}</span>;
}

const TASK_STATUS: Record<TaskStatus, { label: string; color: string; column: string; fill: number }> = {
  todo: { label: 'Todo', color: 'text-muted-foreground', column: 'bg-muted/40', fill: 0 },
  in_progress: { label: 'In Progress', color: 'text-yellow-500', column: 'bg-yellow-500/5', fill: 0.5 },
  in_review: { label: 'In Review', color: 'text-green-500', column: 'bg-green-500/5', fill: 0.75 },
  done: { label: 'Done', color: 'text-blue-500', column: 'bg-blue-500/5', fill: 1 },
};
export const TASK_STATUSES: TaskStatus[] = ['todo', 'in_progress', 'in_review', 'done'];
export const taskStatus = (status: TaskStatus) => TASK_STATUS[status];

export function TaskStatusIcon({ status, className }: { status: TaskStatus; className?: string }) {
  const { fill, color } = TASK_STATUS[status];
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn('size-3.5 shrink-0', color, className)} fill="none">
      {fill === 1 ? (
        <>
          <circle cx="8" cy="8" r="7" fill="currentColor" />
          <path d="m5 8.2 2.1 2.1L11 6.4" stroke="white" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : (
        <>
          <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.5" />
          {fill > 0 && (
            <circle
              cx="8" cy="8" r="2" stroke="currentColor" strokeWidth="4" pathLength={1}
              strokeDasharray={`${fill} 1`} transform="rotate(-90 8 8)"
            />
          )}
        </>
      )}
    </svg>
  );
}

export function PriorityBars({ level }: { level: 1 | 2 | 3 | 4 }) {
  const color = level === 4 ? 'text-red-500' : level === 1 ? 'text-blue-500' : 'text-yellow-500';
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn('size-3.5 shrink-0', color)}>
      {[1, 2, 3, 4].map((bar) => (
        <rect
          key={bar} x={bar * 3.7 - 2.7} y={14 - bar * 3} width="2.6" height={1 + bar * 3} rx="0.8"
          fill="currentColor" fillOpacity={bar <= level ? 1 : 0.22}
        />
      ))}
    </svg>
  );
}

export const LABEL_COLORS: Record<string, string> = {
  feature: 'bg-blue-500/15 text-blue-600 dark:text-blue-300',
  bug: 'bg-red-500/15 text-red-600 dark:text-red-300',
  security: 'bg-orange-500/15 text-orange-600 dark:text-orange-300',
  improvement: 'bg-teal-500/15 text-teal-700 dark:text-teal-300',
};

const TOOL_ICONS: Record<ToolName, typeof Eye> = { Read: Eye, Edit: Pencil, Bash: SquareTerminal, Grep: Search };

function ToolRow({ item }: { item: Extract<DemoItem, { kind: 'tool' }> }) {
  const Icon = TOOL_ICONS[item.name];
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-[0.92em]">
      <Icon className="size-3.5 shrink-0 text-muted-foreground/70" />
      <span className="shrink-0 text-muted-foreground">{item.name}</span>
      {item.name === 'Edit' ? (
        <span className="flex min-w-0 items-center gap-1.5 rounded border border-border px-1.5 py-px">
          <span className="truncate">{item.detail}</span>
          <DiffCount plus={item.plus ?? 0} minus={item.minus ?? 0} />
        </span>
      ) : (
        <span className={cn('truncate text-muted-foreground', item.name !== 'Read' && 'site-mono text-[0.94em]')}>{item.detail}</span>
      )}
      <ChevronRight className="size-3 shrink-0 text-muted-foreground/50" />
    </div>
  );
}

export function DiffCount({ plus, minus }: { plus: number; minus: number }) {
  return (
    <span className="flex shrink-0 gap-1 text-[0.9em] tabular-nums">
      <span className="text-success">+{plus}</span>
      {minus > 0 && <span className="text-red-500 dark:text-red-400">-{minus}</span>}
    </span>
  );
}

export const countDiff = (diff: DemoDiff) => ({
  plus: diff.lines.filter((l) => l.kind === 'add').length,
  minus: diff.lines.filter((l) => l.kind === 'del').length,
});

function QuestionCard({
  item,
  onAnswer,
}: {
  item: Extract<DemoItem, { kind: 'question' }>;
  onAnswer: (option: number) => void;
}) {
  const answered = item.answer !== null;
  return (
    <div className="rounded-xl border border-border bg-muted/30 p-2.5">
      <p className="mb-2">{item.question.prompt}</p>
      <div className="space-y-1.5">
        {item.question.options.map((option, i) => {
          const picked = item.answer === i;
          return (
            <button
              key={option.label}
              type="button"
              disabled={answered}
              onClick={() => onAnswer(i)}
              className={cn(
                'flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-[background-color,opacity] duration-300',
                picked ? 'bg-foreground/15' : 'bg-foreground/[0.05]',
                answered ? !picked && 'opacity-40' : 'cursor-pointer hover:bg-foreground/10',
              )}
            >
              <span>
                <span className="block font-medium">{option.label}</span>
                <span className="mt-0.5 block text-[0.92em] leading-snug text-muted-foreground">{option.description}</span>
              </span>
              {picked && <Check className="site-pop mt-0.5 size-3.5 shrink-0" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** All of the text is laid out at once, so nothing below it moves as it fills in. */
function StreamedText({ text }: { text: string }) {
  return text.split(' ').map((word, i) => (
    <span key={i} className="site-word" style={{ animationDelay: `${i * WORD_MS}ms` }}>{word} </span>
  ));
}

function Item({ item, fresh, onAnswer }: { item: DemoItem; fresh: boolean; onAnswer: (option: number) => void }) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="flex justify-end">
          <p className="max-w-[85%] rounded-2xl rounded-tr-sm border border-border bg-user-bubble px-3 py-2 shadow-sm">{item.text}</p>
        </div>
      );
    case 'text':
      return <p className="text-foreground/90">{fresh ? <StreamedText text={item.text} /> : item.text}</p>;
    case 'tool':
      return <ToolRow item={item} />;
    case 'worked':
      return (
        <p className="flex items-center gap-1 text-[0.92em] text-muted-foreground">
          {item.label}
          <ChevronRight className="size-3 text-muted-foreground/50" />
        </p>
      );
    case 'question':
      return <QuestionCard item={item} onAnswer={onAnswer} />;
  }
}

/** A session's messages, kept scrolled to the newest one. */
export function Transcript({
  session,
  onAnswer,
  className,
}: {
  session: DemoSession;
  onAnswer: (option: number) => void;
  className?: string;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  // Items present when the chat opened don't animate in; later ones do.
  const [shown, setShown] = useState({ id: session.id, count: session.items.length });
  if (shown.id !== session.id) setShown({ id: session.id, count: session.items.length });

  useEffect(() => {
    const box = boxRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [session.id, session.items.length, session.status]);

  return (
    <div ref={boxRef} className={cn('site-scroll min-h-0 flex-1 space-y-3 overflow-y-auto', className)}>
      {session.items.map((item, i) => (
        <div key={`${session.id}-${i}`} className={i >= shown.count && item.kind !== 'text' ? 'site-rise' : undefined}>
          <Item item={item} fresh={i >= shown.count} onAnswer={onAnswer} />
        </div>
      ))}
      {session.status === 'working' && (
        <p className="flex items-center gap-1.5 text-[0.92em] text-muted-foreground">
          <WorkingSpinner size={12} />
          Working
        </p>
      )}
    </div>
  );
}

export function Composer({
  placeholder,
  label,
  onSend,
  typing,
  controls,
  className,
}: {
  placeholder: string;
  label: string;
  onSend: (text: string) => void;
  /** Text the tour is typing, one key at a time. */
  typing?: string;
  controls: ReactNode;
  className?: string;
}) {
  const [text, setText] = useState('');
  useEffect(() => {
    if (!typing) return;
    let length = 0;
    const timer = setInterval(() => {
      length += 1;
      setText(typing.slice(0, length));
      if (length >= typing.length) clearInterval(timer);
    }, KEY_MS);
    return () => {
      clearInterval(timer);
      setText('');
    };
  }, [typing]);
  const send = () => {
    if (!text.trim()) return;
    onSend(text);
    setText('');
  };
  return (
    <form
      className={cn('rounded-3xl border border-border/50 bg-composer shadow-sm', className)}
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <textarea
        rows={1}
        value={text}
        aria-label={label}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
        className="site-scroll block field-sizing-content max-h-20 w-full resize-none bg-transparent px-1.5 py-1 outline-none placeholder:text-muted-foreground/60"
      />
      <div className="mt-1 flex items-center gap-1">
        {controls}
        <button
          type="submit"
          aria-label="Send"
          disabled={!text.trim()}
          className="ml-auto flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity disabled:cursor-default disabled:opacity-35"
        >
          <ArrowUp className="size-3.5" />
        </button>
      </div>
    </form>
  );
}

export function DiffLines({ diff }: { diff: DemoDiff }) {
  let number = 0;
  return (
    <div className="site-mono site-scroll overflow-x-auto py-1 text-[0.92em] leading-[1.7]">
      <div className="w-max min-w-full">
        {diff.lines.map((line, i) => {
          if (line.kind !== 'del') number += 1;
          return (
            <div
              key={i}
              className={cn(
                'flex whitespace-pre pr-3',
                line.kind === 'add' && 'bg-green-500/12 dark:bg-green-500/15',
                line.kind === 'del' && 'bg-red-500/12 dark:bg-red-500/18',
              )}
            >
              <span className="w-8 shrink-0 select-none pr-2 text-right text-muted-foreground/45">{line.kind === 'del' ? '' : number}</span>
              <span className="w-3 shrink-0 select-none text-muted-foreground/60">
                {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ''}
              </span>
              <span>{line.text || ' '}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const KEYWORDS = /(\/\/.*$|'[^']*'|"[^"]*"|`[^`]*`|\b(?:export|async|function|const|return|await|import|from)\b|\b\d[\d.]*\b)/gm;

/** Just enough colour to read as code; not a highlighter. */
export function Code({ code }: { code: string }) {
  return (
    <>
      {code.split(KEYWORDS).map((part, i) => {
        if (i % 2 === 0) return <Fragment key={i}>{part}</Fragment>;
        const color = /^['"`]/.test(part)
          ? 'text-emerald-700 dark:text-emerald-300'
          : part.startsWith('//')
            ? 'text-muted-foreground/60'
            : /^\d/.test(part)
              ? 'text-amber-700 dark:text-amber-300'
              : 'text-inline-code';
        return <span key={i} className={color}>{part}</span>;
      })}
    </>
  );
}
