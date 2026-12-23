'use client';

// A `#` reference drawn as part of a line: the item's current title, under the
// icon the `#` panel gives that kind of thing. Used wherever a reference link
// is drawn (the composer, the description editor and MessageMarkdown), so a
// reference looks the same in a description and in the comments under it.

import { ListTodo, MessageCircle } from 'lucide-react';
import { AutomationIcon } from '@/components/dashboard/automation-icon';

import { INLINE_REF_ICON_SLOT, INLINE_REF_UNDERLINE, MentionSpan } from '@/components/dashboard/inline-ref';
import type { ReferenceKind } from '@/lib/backend-api';
import { referenceLinkMarkdown } from '@/lib/reference-links';
import { isTextSelectionClick } from '@/lib/text-selection';
import { useReferenceInfo } from '@/lib/use-reference-info';
import { ReferenceLink } from '@/components/workspace/reference-link';

const ICON_CLASS = 'block size-3.5 text-muted-foreground';

function ReferenceIcon({ kind }: { kind: ReferenceKind }) {
  if (kind === 'task') return <ListTodo className={ICON_CLASS} />;
  if (kind === 'automation') return <AutomationIcon className={ICON_CLASS} />;
  return <MessageCircle className={ICON_CLASS} />;
}

function InlineReference({
  kind,
  id,
  label,
  dragText,
}: {
  kind: ReferenceKind;
  id: string;
  label: string;
  dragText?: string;
}) {
  const { info, missing } = useReferenceInfo(kind, id);
  const title = info?.title?.trim() || null;
  const fallback = label.replace(/^#/, '');
  return (
    <MentionSpan
      dragText={dragText}
      className={missing ? 'text-muted-foreground' : 'text-reference'}
      title={title ?? undefined}
    >
      <span className={INLINE_REF_ICON_SLOT}>
        <ReferenceIcon kind={kind} />
      </span>
      <span className={INLINE_REF_UNDERLINE}>
        {kind === 'task' && info?.identifier && <span className="opacity-70">{info.identifier} </span>}
        {title ?? fallback}
      </span>
    </MentionSpan>
  );
}

/** The reference as a link to the item's page, navigated in the app (opened
 *  beside the tab inside a workspace). */
export function ReferenceChipLink({
  kind,
  id,
  label,
  dragToComposer = false,
}: {
  kind: ReferenceKind;
  id: string;
  /** The stored link text, `#VIC-42`: shown until the item is read, and for
   *  good when it can't be (deleted, or not visible to this viewer). */
  label: string;
  /** It drags onto a composer: in sent text, not inside an editor. */
  dragToComposer?: boolean;
}) {
  return (
    <ReferenceLink
      kind={kind}
      id={id}
      draggable={false}
      // Marked so the markdown link styles (blue, underlined) leave it alone.
      data-reference-chip=""
      className="group/ref cursor-pointer select-text no-underline"
      onClick={(e) => {
        // A drag that selects text across the reference must not also navigate.
        if (isTextSelectionClick(e)) e.preventDefault();
      }}
    >
      <InlineReference
        kind={kind}
        id={id}
        label={label}
        dragText={dragToComposer ? referenceLinkMarkdown(kind, id, label) : undefined}
      />
    </ReferenceLink>
  );
}
