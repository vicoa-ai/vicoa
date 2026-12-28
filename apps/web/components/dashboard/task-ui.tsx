'use client';

// Design system for the human task tracker: SVG status icons (dashed ring +
// pie fill), 4-bar priority icons, pill-button property pickers, and the shared
// status/priority vocabulary. Used by the tasks page (list + board), the
// task dialog, and the new-session task picker.

import { createContext, useContext, useMemo, useState } from 'react';
import {
  CalendarClock,
  CalendarDays,
  CalendarOff,
  Check,
  CornerDownRight,
  CornerUpRight,
  Folder,
  FolderOpen,
  MoreHorizontal,
  Pencil,
  Play,
  Repeat,
  SquareDashed,
  Tag,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  AgentProfile,
  ProjectResponse,
  TaskLabelResponse,
  TaskPriority,
  TaskResponse,
  TaskStatus,
  UpdateTaskRequest,
} from '@/lib/backend-api';
import { projectIconSrc } from '@/lib/project-icons';
import { PrincipalAvatar } from '@/components/ui/principal-avatar';
import { RollingNumber } from '@/components/ui/rolling-number';
import { TextSwap } from '@/components/ui/swap';
import { useChanged } from '@/lib/hooks/use-changed';
import {
  principalDisplayName,
  principalForAvatar,
  type Principal,
} from '@/lib/principals';
import { cn } from '@/lib/utils';
import { pointerWithin, closestCenter, type CollisionDetection } from '@dnd-kit/core';

// ---------------------------------------------------------------------------
// Status / priority vocabulary (colors from vicoa's palette; no
// warning/success/info tokens here)
// ---------------------------------------------------------------------------

// Open states first, then the two closed ones, so Blocked sits with the work
// still in flight instead of after Done.
export const STATUS_ORDER: TaskStatus[] = [
  'backlog',
  'todo',
  'in_progress',
  'in_review',
  'blocked',
  'done',
  'cancelled',
];

/** Dark lifts the card with a lighter fill, because a shadow doesn't show there. */
export const TASK_CARD =
  'border border-border bg-card dark:bg-[color-mix(in_srgb,var(--color-secondary),var(--color-background)_22%)]';
export const TASK_CARD_HOVER = 'transition-colors hover:bg-accent/30 dark:hover:bg-secondary';

export const STATUS_CONFIG: Record<
  TaskStatus,
  { label: string; iconColor: string; hoverBg: string; columnBg: string }
> = {
  backlog: {
    label: 'Backlog',
    iconColor: 'text-muted-foreground',
    hoverBg: 'hover:bg-accent',
    columnBg: 'bg-muted/40',
  },
  todo: {
    label: 'Todo',
    iconColor: 'text-muted-foreground',
    hoverBg: 'hover:bg-accent',
    columnBg: 'bg-muted/40',
  },
  in_progress: {
    label: 'In Progress',
    iconColor: 'text-yellow-500',
    hoverBg: 'hover:bg-yellow-500/10',
    columnBg: 'bg-yellow-500/5',
  },
  in_review: {
    label: 'In Review',
    iconColor: 'text-green-500',
    hoverBg: 'hover:bg-green-500/10',
    columnBg: 'bg-green-500/5',
  },
  done: {
    label: 'Done',
    iconColor: 'text-blue-500',
    hoverBg: 'hover:bg-blue-500/10',
    columnBg: 'bg-blue-500/5',
  },
  blocked: {
    label: 'Blocked',
    iconColor: 'text-red-500',
    hoverBg: 'hover:bg-red-500/10',
    columnBg: 'bg-red-500/5',
  },
  cancelled: {
    label: 'Cancelled',
    iconColor: 'text-muted-foreground',
    hoverBg: 'hover:bg-accent',
    columnBg: 'bg-muted/40',
  },
};

export const PRIORITY_ORDER: TaskPriority[] = ['urgent', 'high', 'medium', 'low', 'none'];

export const PRIORITY_CONFIG: Record<
  TaskPriority,
  { label: string; color: string; badgeBg: string; badgeText: string }
> = {
  urgent: { label: 'Urgent', color: 'text-red-500', badgeBg: 'bg-red-500/10', badgeText: 'text-red-500' },
  high: { label: 'High', color: 'text-yellow-500', badgeBg: 'bg-yellow-500/10', badgeText: 'text-yellow-600 dark:text-yellow-500' },
  medium: { label: 'Medium', color: 'text-yellow-500', badgeBg: 'bg-yellow-500/10', badgeText: 'text-yellow-600 dark:text-yellow-500' },
  low: { label: 'Low', color: 'text-blue-500', badgeBg: 'bg-blue-500/10', badgeText: 'text-blue-500' },
  none: { label: 'No priority', color: 'text-muted-foreground', badgeBg: 'bg-muted', badgeText: 'text-muted-foreground' },
};

/** A project's name, or "No project" for the unfiled bucket (a null
 *  `project_id`, not a project row) — one label for it on every surface. */
export const NO_PROJECT_LABEL = 'No project';

export function projectLabel(project: ProjectResponse | undefined | null): string {
  return project?.name ?? NO_PROJECT_LABEL;
}

export function formatTaskDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Parse a calendar day ("yyyy-mm-dd") as local midnight, not UTC midnight.
 *  `new Date('2026-07-24')` is UTC, which renders as the 23rd anywhere west of
 *  Greenwich — the day the user picked has to survive the round trip. */
export function dateOnlyToLocalDate(value: string): Date | undefined {
  const parts = value.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return undefined;
  const [year, month, day] = parts;
  return new Date(year, month - 1, day);
}

/** Inverse of {@link dateOnlyToLocalDate}: a local Date → "yyyy-mm-dd". */
export function toDateOnly(date: Date): string {
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Short label for a calendar day, e.g. "Jul 24". */
export function formatDateOnly(value: string): string | null {
  const date = dateOnlyToLocalDate(value);
  if (!date) return null;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function isPastDate(iso: string | null): boolean {
  if (!iso) return false;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return date.getTime() < today.getTime();
}

// ---------------------------------------------------------------------------
// StatusIcon
//
// Every status is drawn in the same 16×16 frame. Open work is a ring whose
// middle fills in as the task moves along: empty for Todo, half for In
// Progress, three quarters for In Review. Backlog is that ring broken into
// dashes (queued, not started), Blocked puts a bar across it, Cancelled a
// cross. Done is the only solid glyph: a full disc with a check.
// ---------------------------------------------------------------------------

const GLYPH_MID = 8;
const RING_STROKE = 1.75;
/** Inset by half the stroke so the ring's outer edge meets the frame's edge. */
const RING_RADIUS = GLYPH_MID - 1 - RING_STROKE / 2;
/**
 * The middle fill is a circle stroked as wide as its own diameter: a dash
 * `fraction` long (with `pathLength={1}`) paints a wedge of that share of the
 * disc, starting at 12 o'clock once the circle is rotated a quarter turn back.
 */
const WEDGE_RADIUS = 1.8;

type StatusGlyph = {
  /** Share of the middle that is filled, 0..1. */
  fill: number;
  /** Ring broken into dashes. */
  dashed?: boolean;
  /** What is drawn across the middle. */
  mark?: 'bar' | 'cross' | 'check';
};

const STATUS_GLYPHS: Record<TaskStatus, StatusGlyph> = {
  backlog: { fill: 0, dashed: true },
  todo: { fill: 0 },
  in_progress: { fill: 0.5 },
  in_review: { fill: 0.75 },
  blocked: { fill: 0, mark: 'bar' },
  done: { fill: 1, mark: 'check' },
  cancelled: { fill: 0, mark: 'cross' },
};

function StatusMark({ mark }: { mark: NonNullable<StatusGlyph['mark']> }) {
  const stroke = {
    fill: 'none',
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };
  switch (mark) {
    case 'bar':
      return <path d="M5 8h6" stroke="currentColor" {...stroke} />;
    case 'cross':
      return <path d="M5.75 5.75l4.5 4.5m0-4.5l-4.5 4.5" stroke="currentColor" {...stroke} />;
    case 'check':
      // Drawn in white on the solid disc.
      return <path d="M5.1 8.2l1.95 1.95L10.9 6.1" stroke="white" {...stroke} />;
  }
}

export function StatusIcon({
  status,
  className = 'h-4 w-4',
  inheritColor = false,
}: {
  status: TaskStatus;
  className?: string;
  inheritColor?: boolean;
}) {
  const glyph = STATUS_GLYPHS[status];
  const changed = useChanged(status);
  return (
    <svg
      key={status}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={cn(
        className,
        inheritColor ? '' : STATUS_CONFIG[status].iconColor,
        'shrink-0',
        changed && 'motion-pop-in',
      )}
    >
      {glyph.fill >= 1 ? (
        <circle cx={GLYPH_MID} cy={GLYPH_MID} r={GLYPH_MID - 1} fill="currentColor" />
      ) : (
        <>
          <circle
            cx={GLYPH_MID}
            cy={GLYPH_MID}
            r={RING_RADIUS}
            stroke="currentColor"
            strokeWidth={RING_STROKE}
            // 12 dashes: pathLength makes each dash + gap exactly 1/12 of the ring.
            {...(glyph.dashed ? { pathLength: 24, strokeDasharray: '1 1' } : {})}
          />
          {glyph.fill > 0 && (
            <circle
              cx={GLYPH_MID}
              cy={GLYPH_MID}
              r={WEDGE_RADIUS}
              stroke="currentColor"
              strokeWidth={WEDGE_RADIUS * 2}
              pathLength={1}
              strokeDasharray={`${glyph.fill} 1`}
              transform={`rotate(-90 ${GLYPH_MID} ${GLYPH_MID})`}
            />
          )}
        </>
      )}
      {glyph.mark && <StatusMark mark={glyph.mark} />}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// PriorityIcon
//
// A row of four rising bars, lit from the left: Low lights one, Urgent all
// four. No priority is a flat dash, so it doesn't read as "low".
// ---------------------------------------------------------------------------

/** How many of the four bars a priority lights. */
export const PRIORITY_LEVEL: Record<TaskPriority, number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
  urgent: 4,
};

// Four 2.6-wide bars, 3.8 apart, span x 1..15; heights 4..13 span y 1.5..14.5.
const PRIORITY_BAR_WIDTH = 2.6;
const PRIORITY_BAR_PITCH = 3.8;
const PRIORITY_BAR_BASELINE = 14.5;

export function PriorityIcon({
  priority,
  className = '',
  inheritColor = false,
}: {
  priority: TaskPriority;
  className?: string;
  inheritColor?: boolean;
}) {
  const level = PRIORITY_LEVEL[priority];
  const color = inheritColor ? '' : PRIORITY_CONFIG[priority].color;
  const changed = useChanged(priority);
  return (
    <svg
      key={priority}
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={cn('h-3.5 w-3.5 shrink-0', color, className, changed && 'motion-pop-in')}
    >
      {level === 0 ? (
        <path d="M3.5 8h9" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" />
      ) : (
        [1, 2, 3, 4].map((bar) => {
          const height = 1 + bar * 3;
          return (
            <rect
              key={bar}
              x={1 + (bar - 1) * PRIORITY_BAR_PITCH}
              y={PRIORITY_BAR_BASELINE - height}
              width={PRIORITY_BAR_WIDTH}
              height={height}
              rx={0.8}
              fill="currentColor"
              fillOpacity={bar <= level ? 1 : 0.22}
            />
          );
        })
      )}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// ProjectIcon — the project's image or emoji, else a line icon
// ---------------------------------------------------------------------------

/**
 * A project's icon, rendering the full fallback chain (identity-unification
 * §5d): uploaded/seeded image → emoji `icon` → a muted Folder glyph → a dashed
 * square when there's no project at all (the unfiled "No project" slot). The
 * defaults are line icons, like the status/priority/date glyphs on the
 * neighbouring pills, so only a chosen image or emoji reads as an identity.
 * "No project" isn't a dashed circle because that's the Backlog status.
 * `open` draws that default folder open, for an expanded sidebar group.
 * `className` sizes the box (default `size-3.5`); the image fills it, so a
 * larger box just needs a bigger `size-*`.
 */
export function ProjectIcon({
  project,
  open = false,
  className,
}: {
  project?: {
    id?: string;
    name?: string | null;
    icon?: string | null;
    icon_image_uri?: string | null;
    updated_at?: string;
  } | null;
  open?: boolean;
  className?: string;
}) {
  const box = cn('size-3.5 shrink-0', className);

  const src = project && project.id ? projectIconSrc({
    id: project.id,
    icon_image_uri: project.icon_image_uri,
    updated_at: project.updated_at,
  }) : null;
  if (src) {
    // eslint-disable-next-line @next/next/no-img-element -- authed proxy stream, not a static asset
    return (
      <img
        src={src}
        alt=""
        aria-hidden="true"
        // Small default radius for sidebar/nav sizes; the Display pane overrides
        // it (via className) to a larger, shared radius on its big icon.
        className={cn('rounded-[3px] object-cover', box)}
      />
    );
  }

  if (project?.icon) {
    return (
      <span
        aria-hidden="true"
        className={cn('inline-flex items-center justify-center text-xs leading-none', box)}
      >
        {project.icon}
      </span>
    );
  }

  if (project) {
    const Glyph = open ? FolderOpen : Folder;
    return <Glyph aria-hidden="true" className={cn('text-muted-foreground', box)} />;
  }

  return <SquareDashed aria-hidden="true" className={cn('text-muted-foreground', box)} />;
}

/**
 * "VIC-42" — the task's identifier, wherever a task is listed.
 *
 * Always rendered, not behind the display menu that governs priority, labels
 * and dates. Those are properties you may not care about; this is the task's
 * name. The whole reason the key exists (D-B) is to give every task something
 * speakable and greppable to use in chat, in an agent prompt and in a commit
 * message — hiding it by default would defeat the feature.
 *
 * Renders nothing when the task has no identifier: a project only takes a key
 * on its first task, and rows created before the backfill have no number. A
 * placeholder there would look like a reference that doesn't resolve.
 */
export function TaskIdentifier({
  task,
  className,
}: {
  task: Pick<TaskResponse, 'identifier'>;
  className?: string;
}) {
  if (!task.identifier) return null;
  return (
    <span
      className={cn(
        'shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground/70',
        className,
      )}
    >
      {task.identifier}
    </span>
  );
}

// ---------------------------------------------------------------------------
// PillButton — the trigger every property picker renders
//
// Two shapes, same component. `pill` is the outlined chip the create dialog
// packs into a wrapping row. `row` is the full-width borderless line a sidebar
// wants: under a group heading, a column of them reads as a property list, and
// eight outlined chips stacked vertically would read as eight buttons.
//
// The shape travels by context rather than by a prop so the rail sets it once
// instead of every picker growing (and forwarding) a `variant`.
// ---------------------------------------------------------------------------

type PillVariant = 'pill' | 'row';

const PillVariantContext = createContext<PillVariant>('pill');

/** Render every picker inside as a full-width sidebar row. */
export function PropertyRows({ children }: { children: React.ReactNode }) {
  return (
    <PillVariantContext.Provider value="row">
      <div className="space-y-0.5">{children}</div>
    </PillVariantContext.Provider>
  );
}

export function PillButton({
  children,
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const variant = useContext(PillVariantContext);
  return (
    <button
      type="button"
      className={cn(
        'inline-flex items-center gap-1.5 border transition-colors cursor-pointer',
        'hover:bg-accent/60',
        'data-[state=open]:bg-accent data-[state=open]:text-accent-foreground',
        'disabled:cursor-not-allowed disabled:hover:bg-transparent',
        variant === 'row'
          ? 'w-full justify-start rounded-md border-transparent px-2 py-1.5 text-sm'
          : 'rounded-full px-2.5 py-1 text-xs',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

// ---------------------------------------------------------------------------
// PropertyPicker — generic popover list shell + PickerItem rows
// ---------------------------------------------------------------------------

export function PickerItem({
  selected,
  onClick,
  hoverClassName,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  hoverClassName?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors cursor-pointer',
        hoverClassName ?? 'hover:bg-accent',
      )}
    >
      {children}
      {selected && <Check className="ml-auto h-3.5 w-3.5 shrink-0" />}
    </button>
  );
}

export function PickerPopover({
  open,
  onOpenChange,
  trigger,
  width = 'w-44',
  children,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  trigger: React.ReactNode;
  width?: string;
  children: React.ReactNode;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="start" className={cn(width, 'p-1')}>
        {children}
      </PopoverContent>
    </Popover>
  );
}

export function StatusPickerPill({
  status,
  onSelect,
}: {
  status: TaskStatus;
  onSelect: (status: TaskStatus) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <PickerPopover
      open={open}
      onOpenChange={setOpen}
      trigger={
        <PillButton>
          <StatusIcon status={status} className="h-3.5 w-3.5" />
          <TextSwap className="truncate">{STATUS_CONFIG[status].label}</TextSwap>
        </PillButton>
      }
    >
      {STATUS_ORDER.map((s) => (
        <PickerItem
          key={s}
          selected={s === status}
          hoverClassName={STATUS_CONFIG[s].hoverBg}
          onClick={() => {
            onSelect(s);
            setOpen(false);
          }}
        >
          <StatusIcon status={s} className="h-3.5 w-3.5" />
          <span>{STATUS_CONFIG[s].label}</span>
        </PickerItem>
      ))}
    </PickerPopover>
  );
}

export function PriorityPickerPill({
  priority,
  onSelect,
}: {
  priority: TaskPriority;
  onSelect: (priority: TaskPriority) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <PickerPopover
      open={open}
      onOpenChange={setOpen}
      trigger={
        <PillButton>
          <PriorityIcon priority={priority} />
          <TextSwap className="truncate">{PRIORITY_CONFIG[priority].label}</TextSwap>
        </PillButton>
      }
    >
      {PRIORITY_ORDER.map((p) => {
        const c = PRIORITY_CONFIG[p];
        return (
          <PickerItem
            key={p}
            selected={p === priority}
            onClick={() => {
              onSelect(p);
              setOpen(false);
            }}
          >
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium',
                c.badgeBg,
                c.badgeText,
              )}
            >
              <PriorityIcon priority={p} className="h-3 w-3" inheritColor />
              {c.label}
            </span>
          </PickerItem>
        );
      })}
    </PickerPopover>
  );
}

export function ProjectPickerPill({
  projects,
  projectId,
  onSelect,
}: {
  projects: ProjectResponse[];
  projectId: string | null;
  /** `null` files the task under No project. */
  onSelect: (projectId: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = projects.find((p) => p.id === projectId) ?? null;
  return (
    <PickerPopover
      open={open}
      onOpenChange={setOpen}
      width="w-52"
      trigger={
        <PillButton>
          <ProjectIcon project={current} />
          <span className="max-w-32 truncate">{projectLabel(current)}</span>
        </PillButton>
      }
    >
      {/* The unfiled option leads, like "Unassigned" in the assignee pill. */}
      <PickerItem
        selected={!projectId}
        onClick={() => {
          onSelect(null);
          setOpen(false);
        }}
      >
        <ProjectIcon project={null} />
        <span className="text-muted-foreground">{NO_PROJECT_LABEL}</span>
      </PickerItem>
      {projects.map((project) => (
        <PickerItem
          key={project.id}
          selected={project.id === projectId}
          onClick={() => {
            onSelect(project.id);
            setOpen(false);
          }}
        >
          <ProjectIcon project={project} />
          <span className="truncate">{projectLabel(project)}</span>
        </PickerItem>
      ))}
    </PickerPopover>
  );
}

/**
 * All descendants of `rootId` in the flat task list (children, grandchildren, …).
 * Used to exclude a task's own subtree from the parent picker so the client
 * can't offer a parent that would create a cycle (the backend rejects it too,
 * via `_validate_parent` — this is just UX).
 */
export function collectDescendantIds(
  tasks: TaskResponse[],
  rootId: string,
): Set<string> {
  const childrenOf = new Map<string, string[]>();
  for (const t of tasks) {
    if (!t.parent_task_id) continue;
    const list = childrenOf.get(t.parent_task_id) ?? [];
    list.push(t.id);
    childrenOf.set(t.parent_task_id, list);
  }
  const out = new Set<string>();
  const stack = [...(childrenOf.get(rootId) ?? [])];
  while (stack.length) {
    const id = stack.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    for (const child of childrenOf.get(id) ?? []) stack.push(child);
  }
  return out;
}

/** Past this many people and agents, the assignee picker gets a search box. */
const ASSIGNEE_SEARCH_MIN = 8;

const PICKER_GROUP_LABEL = 'px-2 pb-1 pt-2 text-[0.8rem] font-normal text-muted-foreground';

/**
 * Assignee picker pill: Unassigned, you, the other people on the task's
 * project (its team's members), then the agents. The people and agents passed
 * in are already the ones the backend accepts for this project.
 */
export function AssigneePickerPill({
  assignee,
  viewer,
  people = [],
  agentProfiles,
  onSelect,
}: {
  assignee: Principal | null;
  /** The signed-in user, listed first. */
  viewer: Principal | null;
  /** Everyone else the task can go to: its team's members (may include the viewer). */
  people?: Principal[];
  agentProfiles: AgentProfile[];
  onSelect: (next: { type: 'user' | 'agent'; id: string } | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const teammates = people.filter((person) => person.id && person.id !== viewer?.id);
  const searchable =
    (viewer?.id ? 1 : 0) + teammates.length + agentProfiles.length > ASSIGNEE_SEARCH_MIN;
  const needle = query.trim().toLowerCase();
  const matches = (name: string) => !needle || name.toLowerCase().includes(needle);
  const showViewer = !!viewer?.id && matches(principalDisplayName(viewer, viewer));
  const shownTeammates = teammates.filter((person) => matches(principalDisplayName(person, viewer)));
  const shownAgents = agentProfiles.filter((profile) => matches(profile.name));
  // Group labels only once there is a second human to tell apart from the agents.
  const grouped = teammates.length > 0;
  const pick = (next: { type: 'user' | 'agent'; id: string } | null) => {
    onSelect(next);
    setOpen(false);
    setQuery('');
  };
  return (
    <PickerPopover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
      width={grouped ? 'w-56' : 'w-52'}
      trigger={
        <PillButton>
          {assignee ? (
            <>
              <PrincipalAvatar principal={principalForAvatar(assignee, viewer)} size="xs" />
              <span className="truncate">{principalDisplayName(assignee, viewer)}</span>
            </>
          ) : (
            <>
              <UserRound className="h-3.5 w-3.5 text-muted-foreground" />
              <span className="truncate text-muted-foreground">Assign</span>
            </>
          )}
        </PillButton>
      }
    >
      {searchable && (
        <div className="p-1">
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search people and agents…"
            className="h-7 text-xs"
          />
        </div>
      )}
      <div className={cn(searchable && 'custom-scrollbar max-h-72 overflow-y-auto')}>
        <PickerItem selected={!assignee} onClick={() => pick(null)}>
          <UserRound className="h-3.5 w-3.5 text-muted-foreground" />
          <span className="text-muted-foreground">Unassigned</span>
        </PickerItem>
        {grouped && (showViewer || shownTeammates.length > 0) && (
          <div className={PICKER_GROUP_LABEL}>People</div>
        )}
        {showViewer && viewer?.id && (
          <PickerItem
            selected={assignee?.type === 'user' && assignee.id === viewer.id}
            onClick={() => pick({ type: 'user', id: viewer.id! })}
          >
            <PrincipalAvatar principal={principalForAvatar(viewer, viewer)} size="xs" />
            <span className="truncate">{principalDisplayName(viewer, viewer)}</span>
          </PickerItem>
        )}
        {shownTeammates.map((person) => (
          <PickerItem
            key={person.id}
            selected={assignee?.type === 'user' && assignee.id === person.id}
            onClick={() => pick({ type: 'user', id: person.id! })}
          >
            <PrincipalAvatar principal={principalForAvatar(person, viewer)} size="xs" />
            <span className="truncate">{principalDisplayName(person, viewer)}</span>
          </PickerItem>
        ))}
        {grouped && shownAgents.length > 0 && <div className={PICKER_GROUP_LABEL}>Agents</div>}
        {/* Agents are assignable principals, not just runners (§2 layer 1) —
            "Claude owns this one" is the single-player half of assignment. */}
        {shownAgents.map((profile) => (
          <PickerItem
            key={profile.id}
            selected={assignee?.type === 'agent' && assignee.id === profile.id}
            onClick={() => pick({ type: 'agent', id: profile.id })}
          >
            <PrincipalAvatar
              principal={{
                type: 'agent',
                id: profile.id,
                name: profile.name,
                avatarImageUri: profile.avatar_image_uri,
                emoji: profile.emoji,
                updatedAt: profile.updated_at,
              }}
              size="xs"
            />
            <span className="truncate">{profile.name}</span>
          </PickerItem>
        ))}
        {needle && !showViewer && shownTeammates.length === 0 && shownAgents.length === 0 && (
          <p className="px-2 py-3 text-center text-xs text-muted-foreground">No matches</p>
        )}
      </div>
    </PickerPopover>
  );
}

/**
 * Parent-task picker pill (sibling of ProjectPickerPill). Lists the user's
 * tasks in a filterable popover so any task can be made a sub-task of another.
 * `currentTaskId` and its descendants are excluded to keep the tree acyclic;
 * in create mode (`currentTaskId` null) nothing is excluded.
 */

export function ParentPickerPill({
  tasks,
  currentTaskId,
  parentId,
  onSelect,
}: {
  tasks: TaskResponse[];
  currentTaskId: string | null;
  parentId: string | null;
  onSelect: (parentId: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const current = tasks.find((t) => t.id === parentId) ?? null;

  const excluded = useMemo(() => {
    if (!currentTaskId) return new Set<string>();
    const set = collectDescendantIds(tasks, currentTaskId);
    set.add(currentTaskId);
    return set;
  }, [tasks, currentTaskId]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tasks
      .filter((t) => !excluded.has(t.id))
      .filter((t) => (q ? t.title.toLowerCase().includes(q) : true))
      .slice(0, 50);
  }, [tasks, excluded, query]);

  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (!v) setQuery('');
      }}
    >
      <PopoverTrigger asChild>
        <PillButton className={current ? '' : 'text-muted-foreground'}>
          <CornerUpRight className="h-3 w-3 shrink-0" />
          <span className="max-w-40 truncate">{current ? current.title : 'No parent'}</span>
        </PillButton>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-1">
        <div className="p-1">
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tasks…"
            className="h-7 text-xs"
          />
        </div>
        <div className="custom-scrollbar max-h-64 overflow-y-auto">
          <PickerItem
            selected={parentId === null}
            onClick={() => {
              onSelect(null);
              setOpen(false);
            }}
          >
            <X className="h-3.5 w-3.5 text-muted-foreground" />
            <span>No parent</span>
          </PickerItem>
          {results.map((t) => (
            <PickerItem
              key={t.id}
              selected={t.id === parentId}
              onClick={() => {
                onSelect(t.id);
                setOpen(false);
              }}
            >
              <StatusIcon status={t.status} className="h-3.5 w-3.5" />
              <span className="truncate">{t.title}</span>
            </PickerItem>
          ))}
          {results.length === 0 && (
            <p className="px-2 py-3 text-center text-xs text-muted-foreground">No matching tasks</p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Date pill: popover hosting a native date input + Clear. */
export function DatePickerPill({
  label,
  value,
  icon = 'due',
  onChange,
}: {
  label: string;
  /** yyyy-mm-dd or '' */
  value: string;
  icon?: 'start' | 'due';
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const Icon = icon === 'start' ? CalendarClock : CalendarDays;
  const display = value ? formatDateOnly(value) : null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <PillButton className={display ? '' : 'text-muted-foreground'}>
          <Icon className="h-3 w-3 shrink-0" />
          <span>{display ?? label}</span>
        </PillButton>
      </PopoverTrigger>
      {/* The calendar itself is the popover body — opening the pill lands
          straight on a month grid, rather than on a native date input that
          needs a second click to reveal one. */}
      <PopoverContent align="start" className="w-auto p-0">
        <Calendar
          mode="single"
          autoFocus
          selected={value ? dateOnlyToLocalDate(value) : undefined}
          defaultMonth={value ? dateOnlyToLocalDate(value) : undefined}
          onSelect={(date) => {
            onChange(date ? toDateOnly(date) : '');
            setOpen(false);
          }}
        />
        {value && (
          <div className="border-t p-2">
            <button
              type="button"
              onClick={() => {
                onChange('');
                setOpen(false);
              }}
              className="flex w-full cursor-pointer items-center gap-1.5 rounded px-1.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <CalendarOff className="h-3 w-3" />
              Clear {label.toLowerCase()}
            </button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

// ---------------------------------------------------------------------------
// Task actions menu (…) — status / priority / project submenus + actions
// ---------------------------------------------------------------------------

export function TaskActionsMenu({
  task,
  projects,
  onEdit,
  onPatch,
  onDelete,
  onStartSession,
  onCreateAutomation,
  className,
}: {
  task: TaskResponse;
  projects: ProjectResponse[];
  onEdit: (task: TaskResponse) => void;
  onPatch: (taskId: string, patch: UpdateTaskRequest) => void;
  onDelete: (task: TaskResponse) => void;
  onStartSession?: (task: TaskResponse) => void;
  /** Open the automation create form seeded from this task (title + description). */
  onCreateAutomation?: (task: TaskResponse) => void;
  className?: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className={cn('h-6 w-6 p-0 rounded-full text-muted-foreground', className)}
          title="Task actions"
          onClick={(e) => e.stopPropagation()}
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44 text-xs">
        {onStartSession && (
          <>
            <DropdownMenuItem onSelect={() => onStartSession(task)}>
              <Play className="h-3.5 w-3.5 mr-2" />
              Start session
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem onSelect={() => onEdit(task)}>
          <Pencil className="h-3.5 w-3.5 mr-2" />
          Edit
        </DropdownMenuItem>
        {onCreateAutomation && (
          <DropdownMenuItem onSelect={() => onCreateAutomation(task)}>
            <Repeat className="h-3.5 w-3.5 mr-2" />
            Schedule
          </DropdownMenuItem>
        )}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <StatusIcon status={task.status} className="h-3.5 w-3.5 mr-2" />
            Status
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="text-xs">
            {STATUS_ORDER.map((status) => (
              <DropdownMenuItem key={status} onSelect={() => onPatch(task.id, { status })}>
                <StatusIcon status={status} className="h-3.5 w-3.5 mr-2" />
                {STATUS_CONFIG[status].label}
                {status === task.status && <Check className="ml-auto h-3 w-3" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <PriorityIcon priority={task.priority} className="mr-2" />
            Priority
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="text-xs">
            {PRIORITY_ORDER.map((priority) => (
              <DropdownMenuItem
                key={priority}
                onSelect={() => onPatch(task.id, { priority })}
              >
                <PriorityIcon priority={priority} className="mr-2" />
                {PRIORITY_CONFIG[priority].label}
                {priority === task.priority && <Check className="ml-auto h-3 w-3" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <ProjectIcon
              project={projects.find((p) => p.id === task.project_id)}
              className="mr-2"
            />
            Move to project
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="text-xs">
            {projects.map((project) => (
              <DropdownMenuItem
                key={project.id}
                onSelect={() => onPatch(task.id, { project_id: project.id })}
              >
                <ProjectIcon project={project} className="mr-2" />
                {projectLabel(project)}
                {project.id === task.project_id && <Check className="ml-auto h-3 w-3" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="text-red-600 dark:text-red-400 focus:text-red-600 dark:focus:text-red-400"
          onSelect={() => onDelete(task)}
        >
          <Trash2 className="h-3.5 w-3.5 mr-2" />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ---------------------------------------------------------------------------
// Labels (chips + inline-create palette)
// ---------------------------------------------------------------------------

/** sRGB channel (0-255) to linear light, as WCAG's relative luminance defines it. */
/**
 * Text colour for a chip filled with `hex`: near-black on light fills, an
 * off-white on everything else, split on BT.601 luma (the eye weighs green
 * most, blue least). The backend stores labels as #rrggbb only, which matters
 * because the chip inlines the value into a style attribute; anything else
 * falls back to the dark text.
 */
function labelTextColor(hex: string): string {
  const rgb = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!rgb) return '#111827';
  const [r, g, b] = rgb.slice(1).map((pair) => parseInt(pair, 16) / 255);
  return 0.299 * r + 0.587 * g + 0.114 * b > 0.55 ? '#111827' : '#f9fafb';
}

export function LabelChip({ label }: { label: TaskLabelResponse }) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium leading-4"
      style={{ backgroundColor: label.color, color: labelTextColor(label.color) }}
      title={label.name}
    >
      <span className="max-w-[8rem] truncate">{label.name}</span>
    </span>
  );
}

/** Up to `max` chips + a "+n" overflow hint, as on list rows. */
export function LabelChips({
  labels,
  max = 3,
}: {
  labels: TaskLabelResponse[];
  max?: number;
}) {
  if (labels.length === 0) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1 overflow-hidden">
      {labels.slice(0, max).map((label) => (
        <LabelChip key={label.id} label={label} />
      ))}
      {labels.length > max && (
        <span className="text-[11px] text-muted-foreground">+{labels.length - max}</span>
      )}
    </span>
  );
}

/**
 * Colors cycled by hash(name) for inline label creation, so the same name
 * always gets the same color.
 */
export const INLINE_LABEL_COLORS = [
  '#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6',
  '#3b82f6', '#6366f1', '#a855f7', '#ec4899', '#64748b',
] as const;

export function inlineLabelColor(name: string): string {
  // 32-bit FNV-1a over the name's UTF-16 code units.
  let hash = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    hash = Math.imul(hash ^ name.charCodeAt(i), 0x01000193);
  }
  return INLINE_LABEL_COLORS[(hash >>> 0) % INLINE_LABEL_COLORS.length];
}

/** Multi-select label pill: toggle rows + inline create-from-query. */
export function LabelPickerPill({
  labels,
  selectedIds,
  onToggle,
  onCreate,
}: {
  labels: TaskLabelResponse[];
  selectedIds: string[];
  onToggle: (labelId: string) => void;
  /** Create a label named after the query; caller persists + selects it. */
  onCreate?: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const selected = labels.filter((label) => selectedIds.includes(label.id));
  const visible = labels.filter((label) =>
    label.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const canCreate =
    !!onCreate &&
    !!query.trim() &&
    !labels.some((label) => label.name.toLowerCase() === query.trim().toLowerCase());

  return (
    <Popover open={open} onOpenChange={(v) => { setOpen(v); if (!v) setQuery(''); }}>
      <PopoverTrigger asChild>
        {/* Leading icon like every neighbouring pill (status, priority,
            project, dates) — without one this pill read as stray text. */}
        <PillButton className={selected.length > 0 ? '' : 'text-muted-foreground'}>
          <Tag className="h-3 w-3 shrink-0" />
          {selected.length > 0 ? (
            <span className="flex items-center gap-1">
              {selected.slice(0, 2).map((label) => (
                <span
                  key={label.id}
                  className="size-2 rounded-full"
                  style={{ backgroundColor: label.color }}
                />
              ))}
              <span className="max-w-28 truncate">
                {selected.map((label) => label.name).join(', ')}
              </span>
            </span>
          ) : (
            <span>Add label</span>
          )}
        </PillButton>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-52 p-0">
        <div className="border-b px-2 py-1.5">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter or create…"
            className="w-full bg-transparent text-xs outline-none placeholder:text-muted-foreground"
          />
        </div>
        <div className="custom-scrollbar max-h-56 overflow-y-auto p-1">
          {visible.map((label) => (
            <PickerItem
              key={label.id}
              selected={selectedIds.includes(label.id)}
              onClick={() => onToggle(label.id)}
            >
              <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: label.color }} />
              <span className="truncate">{label.name}</span>
            </PickerItem>
          ))}
          {canCreate && (
            <button
              type="button"
              onClick={() => {
                onCreate?.(query.trim());
                setQuery('');
              }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors hover:bg-accent cursor-pointer"
            >
              <span
                className="size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: inlineLabelColor(query.trim()) }}
              />
              Create “{query.trim()}”
            </button>
          )}
          {visible.length === 0 && !canCreate && (
            <p className="px-2 py-2 text-center text-xs text-muted-foreground">No labels</p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ---------------------------------------------------------------------------
// ProgressRing — sub-task progress
// ---------------------------------------------------------------------------

export function ProgressRing({
  done,
  total,
  size = 12,
}: {
  done: number;
  total: number;
  size?: number;
}) {
  const share = total > 0 ? Math.min(done / total, 1) : 0;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className="text-primary"
    >
      <circle cx={8} cy={8} r={6.6} stroke="currentColor" strokeOpacity={0.25} strokeWidth={2} />
      {share > 0 && (
        <circle
          cx={8}
          cy={8}
          r={6.6}
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          // pathLength 1 lets the dash be the share itself; the quarter turn
          // back starts it at 12 o'clock.
          pathLength={1}
          strokeDasharray={`${share} 1`}
          className="transition-[stroke-dasharray] duration-(--motion-slide)"
          transform="rotate(-90 8 8)"
        />
      )}
    </svg>
  );
}

/** "done/total" chip shown on parent rows/cards. */
export function ChildProgressChip({ done, total }: { done: number; total: number }) {
  if (total === 0) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted/60 px-1.5 py-0.5">
      <ProgressRing done={done} total={total} size={14} />
      <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
        <RollingNumber value={done} />/<RollingNumber value={total} />
      </span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Board drop targeting
// ---------------------------------------------------------------------------

/**
 * Where a dragged card lands on the board: on the card under the pointer if
 * there is one, else in the column under the pointer, else on whatever is
 * nearest. Going by the pointer first is what lets a card drop into an empty
 * column: corner-distance matching would pick a card in the next column over.
 */
export function boardCollisionDetection(columnIds: ReadonlySet<string>): CollisionDetection {
  return (args) => {
    const underPointer = pointerWithin(args);
    if (underPointer.length === 0) return closestCenter(args);
    const cards = underPointer.filter(({ id }) => !columnIds.has(String(id)));
    return cards.length > 0 ? cards : underPointer;
  };
}

// ---------------------------------------------------------------------------
// Right-click context menu — same actions as TaskActionsMenu
// ---------------------------------------------------------------------------

export function TaskContextMenu({
  task,
  projects,
  onEdit,
  onPatch,
  onDelete,
  onStartSession,
  onCreateAutomation,
  children,
}: {
  task: TaskResponse;
  projects: ProjectResponse[];
  onEdit: (task: TaskResponse) => void;
  onPatch: (taskId: string, patch: UpdateTaskRequest) => void;
  onDelete: (task: TaskResponse) => void;
  onStartSession?: (task: TaskResponse) => void;
  /** Open the automation create form seeded from this task (title + description). */
  onCreateAutomation?: (task: TaskResponse) => void;
  children: React.ReactNode;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-44 text-xs">
        {onStartSession && (
          <>
            <ContextMenuItem onSelect={() => onStartSession(task)}>
              <Play className="h-3.5 w-3.5 mr-2" />
              Start session
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        <ContextMenuItem onSelect={() => onEdit(task)}>
          <Pencil className="h-3.5 w-3.5 mr-2" />
          Edit
        </ContextMenuItem>
        {onCreateAutomation && (
          <ContextMenuItem onSelect={() => onCreateAutomation(task)}>
            <Repeat className="h-3.5 w-3.5 mr-2" />
            Schedule
          </ContextMenuItem>
        )}
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <StatusIcon status={task.status} className="h-3.5 w-3.5 mr-2" />
            Status
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="text-xs">
            {STATUS_ORDER.map((status) => (
              <ContextMenuItem key={status} onSelect={() => onPatch(task.id, { status })}>
                <StatusIcon status={status} className="h-3.5 w-3.5 mr-2" />
                {STATUS_CONFIG[status].label}
                {status === task.status && <Check className="ml-auto h-3 w-3" />}
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <PriorityIcon priority={task.priority} className="mr-2" />
            Priority
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="text-xs">
            {PRIORITY_ORDER.map((priority) => (
              <ContextMenuItem
                key={priority}
                onSelect={() => onPatch(task.id, { priority })}
              >
                <PriorityIcon priority={priority} className="mr-2" />
                {PRIORITY_CONFIG[priority].label}
                {priority === task.priority && <Check className="ml-auto h-3 w-3" />}
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <ProjectIcon
              project={projects.find((p) => p.id === task.project_id)}
              className="mr-2"
            />
            Move to project
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="text-xs">
            {projects.map((project) => (
              <ContextMenuItem
                key={project.id}
                onSelect={() => onPatch(task.id, { project_id: project.id })}
              >
                <ProjectIcon project={project} className="mr-2" />
                {projectLabel(project)}
                {project.id === task.project_id && <Check className="ml-auto h-3 w-3" />}
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuSeparator />
        <ContextMenuItem
          className="text-red-600 dark:text-red-400 focus:text-red-600 dark:focus:text-red-400"
          onSelect={() => onDelete(task)}
        >
          <Trash2 className="h-3.5 w-3.5 mr-2" />
          Delete
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

// ---------------------------------------------------------------------------
// Small shared pieces
// ---------------------------------------------------------------------------

/** Section/column heading: status icon + label + muted count. */
export function StatusHeading({ status, count }: { status: TaskStatus; count: number }) {
  return (
    <div className="flex items-center gap-2">
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
        <StatusIcon status={status} className="h-3 w-3" />
        {STATUS_CONFIG[status].label}
      </span>
      <span className="text-xs text-muted-foreground">
        <RollingNumber value={count} />
      </span>
    </div>
  );
}

/** Project chip (rounded, muted) used on cards and rows; nothing when unfiled. */
export function ProjectChip({ project }: { project: ProjectResponse | undefined }) {
  if (!project) return null;
  return (
    <span className="inline-flex max-w-[160px] items-center gap-1 rounded-full bg-muted/60 px-1.5 py-0.5 text-[11px] text-muted-foreground">
      <ProjectIcon project={project} />
      <span className="truncate">{project.name}</span>
    </span>
  );
}

/**
 * "Sub-task of …" chip for list rows / board cards, so a sub-task visibly
 * reads as one. Renders nothing when the task has no parent (or the parent
 * isn't in the map, e.g. filtered out).
 */
export function ParentChip({ parent }: { parent: TaskResponse | undefined }) {
  if (!parent) return null;
  return (
    <span
      className="inline-flex max-w-[160px] items-center gap-1 rounded-full bg-muted/60 px-1.5 py-0.5 text-[11px] text-muted-foreground"
      title={`Sub-task of ${parent.title}`}
    >
      <CornerDownRight className="h-3 w-3 shrink-0" />
      <span className="truncate">{parent.title}</span>
    </span>
  );
}
