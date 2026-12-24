'use client';

import { useMemo } from 'react';

import { HighlightedText } from '@/components/dashboard/chat-find-context';
import { FileRefLabel } from '@/components/dashboard/file-chip';
import { LocalPath } from '@/components/dashboard/local-path-link';
import { ReferenceChipLink } from '@/components/dashboard/reference-chip';
import { parseUserMessage, type PickedPassage } from '@/lib/user-message-parts';

function Passages({ passages }: { passages: PickedPassage[] }) {
  return (
    <div className="mt-2 space-y-2">
      {passages.map((passage, i) => (
        <div key={i} className="space-y-1">
          <div className="line-clamp-3 whitespace-pre-wrap break-words border-l-2 border-border pl-2 text-[13px] leading-5 text-muted-foreground">
            {passage.quote}
          </div>
          {passage.comment && <div className="whitespace-pre-wrap break-words">{passage.comment}</div>}
        </div>
      ))}
    </div>
  );
}

export function UserMessageBody({ text, findQuery }: { text: string; findQuery: string }) {
  const parsed = useMemo(() => parseUserMessage(text), [text]);
  return (
    <>
      {parsed.body.length > 0 && (
        <div className="whitespace-pre-wrap break-words overflow-wrap-anywhere">
          {parsed.body.map((part, i) => {
            if (part.kind === 'text') return <HighlightedText key={i} text={part.text} query={findQuery} />;
            if (part.kind === 'reference') {
              return (
                <ReferenceChipLink key={i} kind={part.ref.kind} id={part.ref.id} label={part.label} dragToComposer />
              );
            }
            return (
              <LocalPath key={i} candidate={{ path: part.path, dir: part.dir }}>
                <FileRefLabel path={part.path} dir={part.dir} tone="plain" />
              </LocalPath>
            );
          })}
        </div>
      )}
      {parsed.passages.length > 0 && <Passages passages={parsed.passages} />}
    </>
  );
}
