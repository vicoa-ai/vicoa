'use client';

import { useCallback, useEffect, useRef } from 'react';

type QuoteFileSelection = (typeof import('./selection-quote'))['quoteFileSelection'];

/** Quotes a selection in the open file for the chat. Loaded on its own, since
 *  it brings CodeMirror with it; nothing is quoted until it is here. */
export function useSelectionQuote(path: string): (selection: Selection, host: Element) => string | null {
  const quoteRef = useRef<QuoteFileSelection | null>(null);
  useEffect(() => {
    void import('./selection-quote').then((m) => {
      quoteRef.current = m.quoteFileSelection;
    });
  }, []);
  return useCallback((selection, host) => quoteRef.current?.(path, selection, host) ?? null, [path]);
}
