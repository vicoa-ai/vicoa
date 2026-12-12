import { useCallback, useEffect, useRef, useState } from 'react';

import type { ReferenceCandidate, ReferenceDetail, ReferenceKind } from '@/lib/backend-api';
import {
  activeReferences,
  addReference,
  candidateToComposerReference,
  toComposerReference,
  type ComposerReference,
} from '@/lib/composer-references';
import { referenceLinksIn } from '@/lib/reference-links';

type LoadReference = (kind: ReferenceKind, id: string) => Promise<ReferenceDetail>;

/**
 * The details behind each `#` reference a draft links to, fetched once per
 * item: on a pick, and for a link that arrived some other way (a restored
 * draft, a paste). `referencesFor(text)` pairs the links in a message with
 * them at send time (lib/composer-references `activeReferences`).
 */
export function useReferenceContexts(text: string, load: LoadReference | null) {
  const [known, setKnown] = useState<ComposerReference[]>([]);
  const knownRef = useRef(known);
  knownRef.current = known;
  const requestedRef = useRef(new Set<string>());

  useEffect(() => {
    if (!load) return;
    for (const link of referenceLinksIn(text)) {
      const key = `${link.kind}:${link.id}`;
      if (requestedRef.current.has(key)) continue;
      requestedRef.current.add(key);
      load(link.kind, link.id)
        .then((detail) => setKnown((prev) => addReference(prev, toComposerReference(detail))))
        .catch(() => {
          // The send names it by its link instead; see activeReferences.
        });
    }
  }, [text, load]);

  /** A row was picked: what the panel knew stands in until the fetch lands. */
  const remember = useCallback((item: ReferenceCandidate) => {
    setKnown((prev) =>
      prev.some((r) => r.kind === item.kind && r.id === item.id)
        ? prev
        : addReference(prev, candidateToComposerReference(item)),
    );
  }, []);

  // Read from the ref, so a send doesn't wait on a render since the last fetch.
  const referencesFor = useCallback((body: string) => activeReferences(knownRef.current, body), []);

  return { remember, referencesFor };
}
