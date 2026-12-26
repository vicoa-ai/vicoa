'use client';

import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import Image from 'next/image';
import { ArrowUp, Check, ChevronRight, Eye, MessageCircleQuestion, MessageSquareQuote, Pencil, Search, SquareTerminal, X } from 'lucide-react';
import { AgentTypeIcon } from '@/components/dashboard/agent-type-icon';
import { prPresentation } from '@/components/dashboard/pr-status';
import { WorkingSpinner } from '@/components/dashboard/working-spinner';
import { cn } from '@/lib/utils';
import {
  baseName,
  isAgent,
  PEOPLE,
  PROJECTS,
  writersOf,
  type AgentId,
  type DemoDiff,
  type DemoItem,
  type DemoPr,
  type DemoQuote,
  type DemoSession,
  type DiffLine,
  type LabelId,
  type PersonId,
  type Principal,
  type ProjectId,
  type SessionStatus,
  type TaskStatus,
  type ToolName,
} from './demo-state';
import { KEY_MS } from './scenes';

/** Pace of a reply filling in. */
const WORD_MS = 30;

export function AgentMark({ agent, size = 13, dim = false }: { agent: AgentId; size?: number; dim?: boolean }) {
  return <AgentTypeIcon agentTypeName={agent} size={size} whiteForOpenAI className={cn('shrink-0', dim && 'opacity-60')} />;
}

/** A photo or an initial in a disc. */
export function PersonAvatar({ person, className }: { person: PersonId; className?: string }) {
  const { name, photo } = PEOPLE[person];
  const disc = cn('size-4 shrink-0 rounded-full', className);
  if (photo) return <Image src={photo} alt="" width={128} height={128} className={disc} />;
  return <span aria-hidden className={cn('flex items-center justify-center bg-[#b4557f] text-[9px] font-medium leading-none text-white', disc)}>{name[0]}</span>;
}

export function PrincipalMark({ who, className }: { who: Principal; className?: string }) {
  if (!isAgent(who)) return <PersonAvatar person={who} className={className} />;
  return <span aria-hidden className={cn('flex size-4 shrink-0 items-center justify-center', className)}><AgentMark agent={who} size={14} /></span>;
}

export function Faces({ people, className }: { people: PersonId[]; className?: string }) {
  return (
    <span className="flex -space-x-1">
      {people.map((person) => <PersonAvatar key={person} person={person} className={cn('site-pop ring-1 ring-background', className)} />)}
    </span>
  );
}

export function ProjectIcon({ project, className }: { project: ProjectId; className?: string }) {
  return <Image src={PROJECTS[project].icon} alt="" width={96} height={96} className={cn('size-4 shrink-0 rounded-[4px]', className)} />;
}

export const prIcon = (pr: DemoPr | null) => prPresentation(pr && { ...pr, url: '', checks: 'pass' });

export function PrMark({ pr, className }: { pr: DemoPr | null; className?: string }) {
  const { icon: Icon, className: color } = prIcon(pr);
  return <Icon key={pr?.state ?? 'none'} className={cn('size-3.5 shrink-0', pr && 'site-pop', color, className)} />;
}

/** The right end of a session row: working, waiting for you, or when it last ran. */
export function StatusMark({ status, time }: { status: SessionStatus; time: string }) {
  if (status === 'working') {
    return (
      <span className="flex text-muted-foreground" aria-label="Working">
        <WorkingSpinner size={13} />
      </span>
    );
  }
  if (status === 'idle') return <span className="text-[11px] text-muted-foreground">{time}</span>;
  return (
    <span
      className={cn('size-2 rounded-full bg-sky-400', status === 'needs-you' && 'site-ping')}
      aria-label={status === 'needs-you' ? 'Awaiting input' : 'New reply'}
    />
  );
}

const TASK_STATUS: Record<TaskStatus, { label: string; color: string; column: string; fill: number }> = {
  backlog: { label: 'Backlog', color: 'text-muted-foreground', column: 'bg-muted/40', fill: 0 },
  todo: { label: 'Todo', color: 'text-muted-foreground', column: 'bg-muted/40', fill: 0 },
  in_progress: { label: 'In Progress', color: 'text-yellow-500', column: 'bg-yellow-500/5', fill: 0.5 },
  in_review: { label: 'In Review', color: 'text-green-500', column: 'bg-green-500/5', fill: 0.75 },
  done: { label: 'Done', color: 'text-blue-500', column: 'bg-blue-500/5', fill: 1 },
};
export const TASK_STATUSES: TaskStatus[] = ['backlog', 'todo', 'in_progress', 'in_review', 'done'];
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
          <circle
            cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.5"
            {...(status === 'backlog' && { pathLength: 24, strokeDasharray: '1 1' })}
          />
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

const LABELS: Record<LabelId, { fill: string; text: string }> = {
  feature: { fill: '#3b82f6', text: '#f9fafb' },
  bug: { fill: '#ef4444', text: '#f9fafb' },
  improvement: { fill: '#14b8a6', text: '#f9fafb' },
  growth: { fill: '#f97316', text: '#111827' },
};

/** Filled on the board; tinted with an edge in the phone app. */
export function LabelChip({ label, tinted = false }: { label: LabelId; tinted?: boolean }) {
  const { fill, text } = LABELS[label];
  return (
    <span
      className={cn('inline-flex shrink-0 items-center text-[11px] leading-4', tinted ? 'rounded-md border px-2 py-0.5' : 'rounded-full px-2 py-0.5 font-medium')}
      style={tinted ? { backgroundColor: `${fill}2e`, borderColor: `${fill}80` } : { backgroundColor: fill, color: text }}
    >
      {label}
    </span>
  );
}

/** A small mark per file type, in the colours an editor gives them. */
export function FileIcon({ path, className }: { path: string; className?: string }) {
  const box = cn('size-3.5 shrink-0', className);
  const type = path.slice(path.lastIndexOf('.') + 1);
  if (type === 'tsx') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden className={box} fill="none" stroke="#1ba9d6" strokeWidth="1">
        <circle cx="8" cy="8" r="1.3" fill="#1ba9d6" stroke="none" />
        {[0, 60, 120].map((turn) => <ellipse key={turn} cx="8" cy="8" rx="6.8" ry="2.6" transform={`rotate(${turn} 8 8)`} />)}
      </svg>
    );
  }
  if (type === 'dart') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden className={box}>
        <path d="M3.4 3.6 8.2 1.4 14 7.2v6H8.4z" fill="#4fc3f7" />
        <path d="M3.4 3.6 1.4 8.2 7 13.8h6.4z" fill="#0277bd" />
      </svg>
    );
  }
  const [mark, color] = type === 'json' ? ['{}', '#d99a1c'] : type === 'md' ? ['M↓', '#42a5f5'] : type === 'py' ? ['py', '#4b8bbe'] : ['ts', '#3178c6'];
  return (
    <span aria-hidden className={cn(box, 'flex items-center justify-center text-[8px] font-bold leading-none')} style={{ color }}>
      {mark}
    </span>
  );
}

export function DiffCount({ plus, minus }: { plus: number; minus: number }) {
  return (
    <span className="flex shrink-0 gap-1 text-[0.85em] tabular-nums">
      <span className="text-success">+{plus}</span>
      <span className="text-red-500 dark:text-red-400">-{minus}</span>
    </span>
  );
}

export const countDiff = (diff: DemoDiff) => ({
  plus: diff.lines.filter((l) => l.kind === 'add').length,
  minus: diff.lines.filter((l) => l.kind === 'del').length,
});

export const countDiffs = (diffs: DemoDiff[]) =>
  diffs.map(countDiff).reduce((sum, d) => ({ plus: sum.plus + d.plus, minus: sum.minus + d.minus }), { plus: 0, minus: 0 });

const TOOL_ICONS: Record<ToolName, typeof Eye> = { Read: Eye, Edit: Pencil, Write: Pencil, Bash: SquareTerminal, Grep: Search };

type OpenFile = (path: string, changed?: boolean) => void;

function ToolRow({ item, boxed, onOpenFile }: { item: Extract<DemoItem, { kind: 'tool' }>; boxed: boolean; onOpenFile: OpenFile }) {
  const Icon = TOOL_ICONS[item.name];
  const edits = item.name === 'Edit' || item.name === 'Write';
  if (boxed) {
    return (
      <div className="flex min-w-0 items-center gap-2 rounded-xl border border-border px-3 py-2 text-[0.88em]">
        <span className="shrink-0 font-medium">{item.name}</span>
        <span className="site-mono min-w-0 flex-1 truncate text-foreground/85">{item.detail}</span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
      </div>
    );
  }
  return (
    <div className="flex min-w-0 items-center gap-2 text-foreground/75">
      <Icon className="size-3.5 shrink-0" />
      <span className="shrink-0 font-medium">{item.name}</span>
      {edits ? (
        <button
          type="button"
          onClick={() => onOpenFile(item.detail, true)}
          className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded border border-border px-1.5 py-px transition-colors hover:bg-foreground/[0.06]"
        >
          <span className="truncate">{baseName(item.detail)}</span>
          <DiffCount plus={item.plus ?? 0} minus={item.minus ?? 0} />
        </button>
      ) : (
        <span className="truncate">{item.name === 'Read' ? baseName(item.detail) : item.detail}</span>
      )}
    </div>
  );
}

function QuestionCard({ item, tour, onAnswer }: {
  item: Extract<DemoItem, { kind: 'question' }>;
  tour: string;
  onAnswer: (option: number) => void;
}) {
  const [picked, setPicked] = useState(0);
  const answered = item.answer !== null;
  const chosen = item.answer ?? picked;
  return (
    <div className="space-y-2.5">
      <p className="flex items-center gap-2 text-foreground/75">
        <MessageCircleQuestion className="size-3.5" />
        {answered ? 'You answered' : 'Question for you'}
      </p>
      <div className="rounded-xl border border-border p-3 text-[0.9em]">
        <p className="mb-2">{item.question.prompt}</p>
        <div className="space-y-1">
          {item.question.options.map((option, i) => (
            <button
              key={option.label}
              type="button"
              disabled={answered}
              aria-pressed={i === chosen}
              onClick={() => setPicked(i)}
              className={cn(
                'flex w-full items-start justify-between gap-2 rounded-lg px-3 py-2 text-left transition-[background-color,opacity] duration-300',
                i === chosen && 'bg-foreground/10',
                answered ? i !== chosen && 'opacity-40' : 'cursor-pointer hover:bg-foreground/[0.07]',
              )}
            >
              <span>
                <span className="block font-medium">{option.label}</span>
                <span className="mt-0.5 block text-foreground/70">{option.description}</span>
              </span>
              {i === chosen && <Check className="mt-0.5 size-4 shrink-0" />}
            </button>
          ))}
        </div>
        {!answered && (
          <button
            type="button"
            data-tour={tour}
            onClick={() => onAnswer(picked)}
            className="mt-2.5 cursor-pointer rounded-md bg-foreground/15 px-3 py-1.5 font-medium transition-colors hover:bg-foreground/25"
          >
            Submit
          </button>
        )}
      </div>
    </div>
  );
}

const INLINE = /(https:\/\/\S+|\*\*[^*]+\*\*|`[^`]+`|\[\[[^\]]+\]\]|@(?:Claude Code|Codex|OpenCode|Gemini|Maya|Nick)\b)/;

/** All of the text is laid out at once, so nothing below it moves as it fills in. */
export function RichText({ text, fresh = false, marked = null, onOpenFile }: { text: string; fresh?: boolean; marked?: string | null; onOpenFile: OpenFile }) {
  let shown = 0;
  const word = (body: ReactNode, key: number | string, className?: string) => {
    const style: CSSProperties | undefined = fresh ? { animationDelay: `${shown * WORD_MS}ms` } : undefined;
    shown += 1;
    return <span key={key} className={cn(fresh && 'site-word', className)} style={style}>{body}</span>;
  };
  const inline = (line: string) =>
    line.split(INLINE).flatMap((part, i) => {
      if (part.startsWith('https://')) {
        return word(
          <button type="button" onClick={() => onOpenFile(part)} className="cursor-pointer break-all text-left text-reference underline underline-offset-2">{part}</button>,
          i,
        );
      }
      if (part.startsWith('**')) return word(part.slice(2, -2), i, 'font-medium');
      if (part.startsWith('@')) return word(part, i, 'rounded bg-sky-500/15 px-1 py-px text-sky-700 dark:text-sky-300');
      if (part.startsWith('`')) return word(part.slice(1, -1), i, 'site-mono text-[0.92em] text-inline-code');
      if (part.startsWith('[[')) {
        const path = part.slice(2, -2);
        return word(
          <button
            type="button"
            data-tour={`file:${path}`}
            onClick={() => onOpenFile(path)}
            className="inline-flex cursor-pointer items-center gap-1 align-bottom text-reference underline-offset-2 hover:underline"
          >
            <FileIcon path={path} />
            {baseName(path)}
          </button>,
          i,
        );
      }
      return (part.match(/\S+\s*|\s+/g) ?? []).map((w, j) => word(w, `${i}-${j}`));
    });
  return (
    <div className="space-y-1.5">
      {text.split('\n').map((line, i) =>
        line.startsWith('- ') ? (
          <p key={i} className="flex gap-2.5 pl-1">
            <span aria-hidden className="mt-[0.65em] size-1 shrink-0 rounded-full bg-current" />
            <span>
              <span
                data-tour={`say:${line.slice(2)}`}
                className={cn('box-decoration-clone transition-colors duration-300', marked === line.slice(2) && 'bg-sky-500/35')}
              >
                {inline(line.slice(2))}
              </span>
            </span>
          </p>
        ) : (
          <p key={i}>{inline(line)}</p>
        ),
      )}
    </div>
  );
}

/** A passage sent along with a message, and what was said about it. */
function QuotedPassage({ quote }: { quote: DemoQuote }) {
  return (
    <div className="space-y-1">
      <p className="border-l-2 border-foreground/25 pl-2.5 text-foreground/65">
        {quote.source && <span className="block text-[0.88em] text-foreground/50">{quote.source}</span>}
        <span className={cn(quote.source && 'site-mono text-[0.88em]')}>{quote.text}</span>
      </p>
      {quote.comment && <p>{quote.comment}</p>}
    </div>
  );
}

function Item({ item, byline, fresh, look, marked, tour, onAnswer, onOpenFile }: {
  item: DemoItem;
  /** Who wrote it, once more than one person does. */
  byline: PersonId | null;
  fresh: boolean;
  look: 'desktop' | 'phone';
  marked: string | null;
  tour: string;
  onAnswer: (option: number) => void;
  onOpenFile: OpenFile;
}) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="flex flex-col items-end gap-1.5 py-1">
          {byline && (
            <span className="flex items-center gap-1.5 text-[0.85em] font-medium text-muted-foreground">
              {PEOPLE[byline].name}
              <PersonAvatar person={byline} />
            </span>
          )}
          <div className="max-w-[85%] space-y-2.5 rounded-xl rounded-tr-sm border border-border bg-user-bubble px-4 py-2">
            {item.text && <p>{item.text}</p>}
            {item.quotes?.map((quote, i) => <QuotedPassage key={i} quote={quote} />)}
          </div>
        </div>
      );
    case 'text':
      return <RichText text={item.text} fresh={fresh} marked={marked} onOpenFile={onOpenFile} />;
    case 'tool':
      return <ToolRow item={item} boxed={look === 'phone'} onOpenFile={onOpenFile} />;
    case 'worked':
      return (
        <p className="flex items-center gap-1.5 text-foreground/75">
          {item.label}
          <ChevronRight className="size-3.5" />
        </p>
      );
    case 'question':
      return <QuestionCard item={item} tour={tour} onAnswer={onAnswer} />;
  }
}

/** A session's messages, kept scrolled to the newest one. */
export function Transcript({ session, look = 'desktop', marked = null, onAnswer, onOpenFile, className }: {
  session: DemoSession;
  look?: 'desktop' | 'phone';
  /** The line of a reply drawn as selected. */
  marked?: string | null;
  onAnswer: (option: number) => void;
  onOpenFile: OpenFile;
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

  // It gets shorter when the message box grows, and the newest message stays in sight.
  const atEnd = useRef(true);
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const size = new ResizeObserver(() => {
      if (atEnd.current) box.scrollTop = box.scrollHeight;
    });
    size.observe(box);
    return () => size.disconnect();
  }, []);

  const shared = writersOf(session).length > 1;
  const bylineOf = (item: DemoItem, i: number) => {
    const before = session.items[i - 1];
    if (!shared || item.kind !== 'user') return null;
    const from = item.from ?? 'nick';
    return before?.kind === 'user' && (before.from ?? 'nick') === from ? null : from;
  };

  return (
    <div
      ref={boxRef}
      onScroll={({ currentTarget: box }) => {
        atEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
      }}
      className={cn('min-h-0 flex-1 space-y-3.5 overflow-y-auto', look === 'desktop' ? 'site-scroll' : 'site-bare', className)}
    >
      {session.items.map((item, i) => (
        <div key={`${session.id}-${i}`} className={i >= shown.count && item.kind !== 'text' ? 'site-rise' : undefined}>
          <Item item={item} byline={bylineOf(item, i)} fresh={i >= shown.count} look={look} marked={marked} tour={`${look}:submit`} onAnswer={onAnswer} onOpenFile={onOpenFile} />
        </div>
      ))}
      {session.status === 'working' && (
        <p className="flex items-center gap-2 text-foreground/60">
          <WorkingSpinner size={13} />
          Working
        </p>
      )}
    </div>
  );
}

/** Fills in `text` one key at a time, then clears when the tour lets go of it. */
export function useTyped(text: string | undefined, set: (value: string) => void) {
  const setRef = useRef(set);
  setRef.current = set;
  useEffect(() => {
    if (!text) return;
    let length = 0;
    const timer = setInterval(() => {
      length += 1;
      setRef.current(text.slice(0, length));
      if (length >= text.length) clearInterval(timer);
    }, KEY_MS);
    return () => {
      clearInterval(timer);
      setRef.current('');
    };
  }, [text]);
}

function QuoteChip({ quote, onRemove }: { quote: DemoQuote; onRemove: () => void }) {
  return (
    <span className="site-pop flex h-7 w-fit max-w-full items-center gap-1.5 rounded-full border border-border bg-foreground/[0.04] pl-2.5 pr-1 text-xs">
      {quote.source ? <FileIcon path={quote.source.split(':')[0]} /> : <MessageSquareQuote className="size-3.5 shrink-0 text-muted-foreground" />}
      <span className="max-w-[20ch] truncate">{quote.source ?? quote.text}</span>
      {quote.comment && (
        <span className="max-w-[24ch] truncate border-l border-foreground/25 pl-1.5 text-muted-foreground">{quote.comment}</span>
      )}
      <button type="button" aria-label="Remove quote" onClick={onRemove} className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground">
        <X className="size-3" />
      </button>
    </span>
  );
}

/** Beside what is picked: what you want to say about it. */
export function CommentBox({ typing, focus, onDone, className }: { typing?: string; focus?: boolean; onDone: (comment: string) => void; className?: string }) {
  const [text, setText] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  useTyped(typing, setText);
  useEffect(() => {
    if (focus) inputRef.current?.focus({ preventScroll: true });
  }, [focus]);
  return (
    <form
      className={cn('site-rise flex items-center rounded-full border border-border bg-composer py-1 pl-3.5 pr-1 font-sans text-xs text-foreground shadow-lg', className)}
      onSubmit={(e) => {
        e.preventDefault();
        onDone(text);
      }}
    >
      <input
        ref={inputRef}
        value={text}
        onChange={(e) => setText(e.target.value)}
        aria-label="Comment"
        placeholder="Add optional comment"
        className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground/60"
      />
      <button type="submit" aria-label="Add comment" data-tour="comment-done" className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground">
        <Check className="size-3.5" />
      </button>
    </form>
  );
}

export function Composer({ placeholder, label, onSend, typing, quotes = [], onRemoveQuote, controls, tour, className }: {
  placeholder: string;
  label: string;
  onSend: (text: string) => void;
  /** Text the tour is typing, one key at a time. */
  typing?: string;
  quotes?: DemoQuote[];
  onRemoveQuote?: (index: number) => void;
  controls: ReactNode;
  tour?: string;
  className?: string;
}) {
  const [text, setText] = useState('');
  useTyped(typing, setText);
  const empty = !text.trim() && quotes.length === 0;
  const send = () => {
    if (empty) return;
    onSend(text);
    setText('');
  };
  return (
    <form
      className={cn('border border-border/40 bg-composer', className)}
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      {quotes.length > 0 && (
        <div className="mb-2.5 flex flex-wrap gap-1.5">
          {quotes.map((quote, i) => <QuoteChip key={i} quote={quote} onRemove={() => onRemoveQuote?.(i)} />)}
        </div>
      )}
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
        className="site-bare block field-sizing-content max-h-24 w-full resize-none bg-transparent outline-none placeholder:text-muted-foreground/60"
      />
      <div className="mt-3 flex items-center gap-1">
        {controls}
        <button
          type="submit"
          aria-label="Send"
          data-tour={tour}
          disabled={empty}
          className="ml-auto flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity disabled:cursor-default disabled:opacity-45"
        >
          <ArrowUp className="size-4" />
        </button>
      </div>
    </form>
  );
}

const TOKEN =
  /(\/\/.*$|^#.*$)|('[^']*'|"[^"]*"|`[^`]*`)|\b(import|export|from|type|async|await|function|const|return|if|for|in|final|class|extends|required|bool|int|void|def|self|None)\b|\b([A-Z]\w*)\b|\b([a-z]\w*)(?=\()|\b(\d[\d.]*)\b/g;
const TOKEN_COLORS = [
  'text-slate-500 dark:text-[#7f848e]',
  'text-[#3f8a3d] dark:text-[#98c379]',
  'text-[#a626a4] dark:text-[#c678dd]',
  'text-[#a86c00] dark:text-[#e5c07b]',
  'text-[#3465d1] dark:text-[#61afef]',
  'text-[#a86c00] dark:text-[#d19a66]',
];

/** Just enough colour to read as code; not a highlighter. */
export function Code({ code }: { code: string }) {
  const out: ReactNode[] = [];
  let at = 0;
  for (const match of code.matchAll(TOKEN)) {
    const kind = match.slice(1).findIndex((group) => group !== undefined);
    if (match.index > at) out.push(<Fragment key={at}>{code.slice(at, match.index)}</Fragment>);
    out.push(<span key={`t${match.index}`} className={TOKEN_COLORS[kind]}>{match[0]}</span>);
    at = match.index + match[0].length;
  }
  out.push(<Fragment key="end">{code.slice(at)}</Fragment>);
  return <>{out}</>;
}

export const EDITOR = 'site-mono bg-[#fafafa] text-[12px] leading-[1.6] text-[#383a42] dark:bg-[#282c34] dark:text-[#abb2bf]';

/** Lines worth showing when only the changes are: those next to one. */
function nearChange(lines: DiffLine[], i: number): boolean {
  return [i - 1, i, i + 1].some((at) => lines[at] && lines[at].kind !== 'same');
}

export function DiffLines({ path, lines, folded = false, picked = null, onPick, below, className }: {
  path: string;
  lines: DiffLine[];
  /** Leaves out what is far from any change. */
  folded?: boolean;
  picked?: number | null;
  onPick?: (line: number) => void;
  /** Drawn under the picked line. */
  below?: ReactNode;
  className?: string;
}) {
  let number = 0;
  return (
    <div className={cn('site-bare @container overflow-auto py-1', EDITOR, className)}>
      <div className="w-max min-w-full">
        {lines.map((line, i) => {
          if (line.kind !== 'del') number += 1;
          if (folded && !nearChange(lines, i)) {
            return i > 0 && nearChange(lines, i - 1) && lines.slice(i).some((l) => l.kind !== 'same') ? (
              <div key={i} className="my-1 border-t border-dashed border-foreground/20" />
            ) : null;
          }
          return (
            <Fragment key={i}>
              <div
                role={onPick && 'button'}
                tabIndex={onPick && 0}
                aria-label={onPick && `Comment on line ${number}`}
                data-tour={onPick && `line:${path}:${i}`}
                onClick={onPick && (() => onPick(i))}
                onKeyDown={onPick && ((e) => e.key === 'Enter' && onPick(i))}
                className={cn(
                  'flex whitespace-pre pr-3',
                  onPick && 'cursor-pointer hover:bg-foreground/[0.05]',
                  line.kind === 'add' && 'bg-green-600/12 dark:bg-green-500/15',
                  line.kind === 'del' && 'bg-red-600/12 dark:bg-red-500/20',
                  picked === i && 'bg-sky-500/30 dark:bg-sky-500/30',
                )}
              >
                <span className="w-10 shrink-0 select-none pr-3 text-right opacity-45">{line.kind === 'del' ? '' : number}</span>
                <span><Code code={line.text || ' '} /></span>
              </div>
              {picked === i && below}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
