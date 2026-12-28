'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { MessageSquareQuote, Pencil, Trash2, X } from 'lucide-react';
import { FlipList } from '@/components/ui/flip-list';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { AnnotationCommentField } from '@/components/dashboard/annotation-comment-field';
import type { AnnotationSubject, ChatAnnotation } from '@/lib/chat-annotations';
import { fitRow } from '@/lib/fit-row';
import { cn } from '@/lib/utils';

const MAX_CHIPS = 3;

const SUBJECT_LABEL: Record<AnnotationSubject | 'text', string> = {
  text: 'Selected text:',
  element: 'Selected element:',
  errors: 'Console errors:',
};

/** The row's `gap-1.5`, and room for a two-digit "+N" chip. */
const CHIP_GAP_PX = 6;
const MORE_CHIP_PX = 42;

const MORE_CHIP_ID = 'more';

/** Grace period for the pointer to cross the gap between chip and card. */
const HOVER_CLOSE_DELAY_MS = 150;

const ICON_BUTTON_CLASS =
  'cursor-pointer rounded p-1 text-muted-foreground transition-colors hover:bg-foreground/[0.06] dark:hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

/**
 * Annotations waiting in the composer, on one line however many there are: a
 * chip each, and a "+N" chip that lists them all. Hovering a chip opens its
 * card; so does a click, for touch and keyboard.
 *
 * A comment is edited in place: the pencil, or a click on the comment itself
 * (or on "Add comment" when there is none), turns that one line into the same
 * rounded field the selection menu adds comments with. ⏎ or ✓ saves, Esc
 * cancels, and clicking away, or starting another row's edit, keeps what was
 * typed.
 *
 * The card is a Popover driven by hover rather than a HoverCard so it can hold
 * a text field: it stays open while a comment is being edited even when the
 * pointer wanders off, onto another chip included, and it never takes focus on
 * open, so passing the pointer over a chip doesn't pull the caret out of the
 * composer.
 */
export function AnnotationChips({
  annotations,
  onUpdateComment,
  onRemove,
  onClear,
}: {
  annotations: ChatAnnotation[];
  onUpdateComment: (id: string, comment: string) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
}) {
  const [openChipId, setOpenChipId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const editingIdRef = useRef<string | null>(null);
  editingIdRef.current = editingId;
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Whether the pointer is over a chip or its card. An edit can end with the
  // pointer already elsewhere, and then no pointerleave is coming to close it.
  const hoveringRef = useRef(false);

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  }, []);
  useEffect(() => cancelClose, [cancelClose]);

  const scheduleClose = useCallback(() => {
    cancelClose();
    if (editingIdRef.current) return;
    closeTimerRef.current = setTimeout(() => setOpenChipId(null), HOVER_CLOSE_DELAY_MS);
  }, [cancelClose]);

  const rowRef = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(MAX_CHIPS);
  const candidates = annotations.slice(0, MAX_CHIPS);
  const chips = candidates.slice(0, fits);
  const folded = annotations.length - chips.length;

  // Before paint, so a chip that has no room is never seen.
  useLayoutEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    const measure = () => {
      const items = [...el.querySelectorAll<HTMLElement>('[data-annotation-chip]')];
      setFits(
        fitRow({
          widths: items.map((item) => item.offsetWidth),
          total: annotations.length,
          available: el.clientWidth,
          gap: CHIP_GAP_PX,
          moreWidth: MORE_CHIP_PX,
        }),
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [annotations]);

  const endEdit = useCallback(() => {
    editingIdRef.current = null;
    setEditingId(null);
    if (!hoveringRef.current) scheduleClose();
  }, [scheduleClose]);

  const commitEdit = useCallback(() => {
    const id = editingIdRef.current;
    if (id) onUpdateComment(id, draft);
    endEdit();
  }, [draft, onUpdateComment, endEdit]);

  const startEdit = useCallback(
    (annotation: ChatAnnotation) => {
      const current = editingIdRef.current;
      if (current === annotation.id) return;
      if (current) onUpdateComment(current, draft);
      editingIdRef.current = annotation.id;
      setEditingId(annotation.id);
      setDraft(annotation.comment);
    },
    [draft, onUpdateComment],
  );

  const remove = useCallback(
    (id: string) => {
      if (editingIdRef.current === id) setEditingId(null);
      onRemove(id);
    },
    [onRemove],
  );

  const clear = useCallback(() => {
    setEditingId(null);
    setOpenChipId(null);
    onClear();
  }, [onClear]);

  // A chip that leaves the row (removed, or folded for lack of room) gets no
  // pointerleave, so its card is closed here.
  const openChipGone =
    openChipId !== null && (openChipId === MORE_CHIP_ID ? folded === 0 : !chips.some((chip) => chip.id === openChipId));
  useEffect(() => {
    if (!openChipGone) return;
    hoveringRef.current = false;
    commitEdit();
    setOpenChipId(null);
  }, [openChipGone, commitEdit]);

  const chipProps = (key: string) => ({
    open: openChipId === key,
    onOpen: () => {
      if (openChipId !== key) commitEdit();
      cancelClose();
      setOpenChipId(key);
    },
    // Clicking away keeps what was typed; only Esc throws an edit away.
    onClose: () => {
      commitEdit();
      setOpenChipId(null);
    },
    editing: editingId !== null,
    onCancelEdit: endEdit,
    onPointerEnter: (e: React.PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      hoveringRef.current = true;
      cancelClose();
      if (!editingIdRef.current) setOpenChipId(key);
    },
    onPointerLeave: (e: React.PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      hoveringRef.current = false;
      scheduleClose();
    },
  });

  const row = (annotation: ChatAnnotation) => ({
    annotation,
    draft: editingId === annotation.id ? draft : null,
    onDraftChange: setDraft,
    onEdit: () => startEdit(annotation),
    onSave: commitEdit,
    onRemove: () => remove(annotation.id),
  });

  return (
    <FlipList listRef={rowRef} order={[...chips.map((chip) => chip.id), folded].join()}>
      <div ref={rowRef} className="relative flex w-full min-w-0 items-center gap-1.5 overflow-hidden">
        {candidates.map((annotation, index) => (
          <Chip
            key={annotation.id}
            {...chipProps(annotation.id)}
            flip={index < chips.length ? annotation.id : undefined}
            // Kept in place unseen, so its width is known when room comes back.
            className={index < chips.length ? (chips.length > 1 ? 'shrink-0' : undefined) : 'invisible absolute w-max'}
            label={<ChipLabel annotation={annotation} />}
            onRemove={() => remove(annotation.id)}
          >
            <AnnotationRow {...row(annotation)} />
          </Chip>
        ))}
        {folded > 0 && (
          <Chip
            {...chipProps(MORE_CHIP_ID)}
            flip={MORE_CHIP_ID}
            className="shrink-0"
            label={`+${folded}`}
            ariaLabel={`Show all ${annotations.length} quotes`}
          >
            <ol className="custom-scrollbar max-h-80 divide-y divide-border overflow-y-auto">
              {annotations.map((annotation, index) => (
                <li key={annotation.id}>
                  <AnnotationRow {...row(annotation)} number={index + 1} />
                </li>
              ))}
            </ol>
            <div className="flex justify-end border-t border-border p-1">
              <button
                type="button"
                onClick={clear}
                className="cursor-pointer rounded px-2 py-1 text-xs text-muted-foreground hover:bg-foreground/[0.06] dark:hover:bg-foreground/10 hover:text-foreground"
              >
                Remove all
              </button>
            </div>
          </Chip>
        )}
      </div>
    </FlipList>
  );
}

/** The widths keep three commented chips and "+N" on one line of a full-width
 *  composer. */
function ChipLabel({ annotation }: { annotation: ChatAnnotation }) {
  return (
    <>
      <MessageSquareQuote className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
      <span className={cn('flex min-w-0 items-center gap-1.5', annotation.comment ? 'max-w-[24ch]' : 'max-w-[20ch]')}>
        <span className="min-w-0 truncate">{annotation.subject ? annotation.quote.split('\n', 1)[0] : annotation.quote}</span>
        {annotation.comment && (
          <>
            <span className="h-3 w-px flex-shrink-0 bg-muted-foreground/40" />
            <span className="sr-only">Comment:</span>
            <span className="max-w-[12ch] flex-shrink-0 truncate text-muted-foreground">{annotation.comment}</span>
          </>
        )}
      </span>
    </>
  );
}

function Chip({
  open,
  onOpen,
  onClose,
  editing,
  onCancelEdit,
  onPointerEnter,
  onPointerLeave,
  label,
  ariaLabel,
  onRemove,
  flip,
  className,
  children,
}: {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  editing: boolean;
  onCancelEdit: () => void;
  onPointerEnter: (e: React.PointerEvent) => void;
  onPointerLeave: (e: React.PointerEvent) => void;
  label: ReactNode;
  ariaLabel?: string;
  onRemove?: () => void;
  flip?: string;
  className?: string;
  children: ReactNode;
}) {
  const chipRef = useRef<HTMLDivElement>(null);
  return (
    <Popover open={open} onOpenChange={(next) => !next && onClose()}>
      <PopoverAnchor asChild>
        <div
          ref={chipRef}
          data-flip={flip}
          data-annotation-chip={onRemove ? '' : undefined}
          onPointerEnter={onPointerEnter}
          onPointerLeave={onPointerLeave}
          className={cn(
            'motion-swap-in flex h-7 min-w-0 max-w-full items-center rounded-full border border-border bg-muted-foreground/5 text-xs',
            onRemove && 'pr-1',
            className,
          )}
        >
          <button
            type="button"
            onClick={onOpen}
            aria-expanded={open}
            aria-label={ariaLabel}
            className={cn(
              'flex h-full min-w-0 cursor-pointer items-center gap-1.5 pl-2.5 focus-visible:outline-none',
              onRemove ? 'pr-1.5' : 'pr-2.5',
            )}
          >
            {label}
          </button>
          {onRemove && (
            <button
              type="button"
              onClick={onRemove}
              aria-label="Remove quote"
              className="flex h-5 w-5 flex-shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </PopoverAnchor>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={6}
        className="w-96 max-w-[calc(100vw-2rem)] p-0"
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => {
          if (!editing) return;
          e.preventDefault();
          onCancelEdit();
        }}
        onInteractOutside={(e) => {
          // The chip is the card's own handle, not "outside".
          if (e.target instanceof Node && chipRef.current?.contains(e.target)) e.preventDefault();
        }}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

function AnnotationRow({
  annotation,
  number,
  draft,
  onDraftChange,
  onEdit,
  onSave,
  onRemove,
}: {
  annotation: ChatAnnotation;
  number?: number;
  /** Null while the comment isn't being edited. */
  draft: string | null;
  onDraftChange: (draft: string) => void;
  onEdit: () => void;
  onSave: () => void;
  onRemove: () => void;
}) {
  const editLabel = annotation.comment ? 'Edit comment' : 'Add comment';
  return (
    <div className="flex gap-2 px-3 py-2.5 text-xs">
      {number !== undefined && <span className="w-4 pt-px text-muted-foreground tabular-nums">{number}.</span>}
      <div className="min-w-0 flex-1">
        <div className="flex gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-[11px] text-muted-foreground/60">{SUBJECT_LABEL[annotation.subject ?? 'text']}</span>
            <p
              className={cn(
                'whitespace-pre-wrap break-words',
                number === undefined ? 'custom-scrollbar max-h-60 overflow-y-auto' : 'line-clamp-3',
              )}
            >
              {annotation.quote}
            </p>
            {(draft !== null || annotation.comment) && (
              <span className="mt-1 text-[11px] text-muted-foreground/60">Comment:</span>
            )}
            {draft === null && (
              <button
                type="button"
                onClick={onEdit}
                className={
                  annotation.comment
                    ? '-mx-1 cursor-pointer rounded px-1 text-left whitespace-pre-wrap break-words hover:bg-foreground/[0.06] dark:hover:bg-foreground/10'
                    : 'mt-1 cursor-pointer self-start text-[11px] text-muted-foreground/60 hover:text-foreground'
                }
              >
                {annotation.comment || 'Add comment'}
              </button>
            )}
          </div>
          <div className="flex items-start gap-0.5">
            <button type="button" onClick={onEdit} title={editLabel} aria-label={editLabel} className={ICON_BUTTON_CLASS}>
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onRemove}
              title="Remove"
              aria-label="Remove quote"
              className={ICON_BUTTON_CLASS}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        {draft !== null && (
          // Runs under the icons too, out to the row's right padding.
          <AnnotationCommentField
            value={draft}
            onChange={onDraftChange}
            onSubmit={onSave}
            submitLabel="Save"
            compact
            className="mt-1"
          />
        )}
      </div>
    </div>
  );
}
