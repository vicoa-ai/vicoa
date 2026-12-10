// Draft cache for the new-session prompt, so an unsent message survives
// navigating away and reopening the page. One global draft for the page (not
// keyed by machine/directory), and one per new chat opened as a workspace tab
// ({@link newChatDraftKey}); cleared on successful submit. Mirrors the
// localStorage guards in lib/agent-catalog.ts.

const DRAFT_KEY = 'vicoa:new-session-prompt-draft';

/** Where a new chat tab keeps its unsent prompt. */
export function newChatDraftKey(draftId: string): string {
  return `${DRAFT_KEY}:${draftId}`;
}

export function loadPromptDraft(key: string = DRAFT_KEY): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

export function savePromptDraft(text: string, key: string = DRAFT_KEY): void {
  if (typeof window === 'undefined') return;
  try {
    if (text) window.localStorage.setItem(key, text);
    else window.localStorage.removeItem(key);
  } catch {
    /* ignore quota errors */
  }
}

export function clearPromptDraft(key: string = DRAFT_KEY): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}
