'use client';

/**
 * The new session layout (tabs, splits, links that open beside the chat) is
 * behind this preference while it is being built. Off by default; Settings →
 * Appearance turns it on. Stored through the desktop settings bridge, or
 * localStorage on the web, with a same-document event so an open session
 * page switches as soon as the toggle flips.
 */

import { useSyncExternalStore } from 'react';
import { getPref, setPref } from '@/lib/desktop-prefs';

export const WORKSPACE_LAYOUT_PREF = 'workspace-layout';
const CHANGE_EVENT = 'vicoa:workspace-layout-pref';

export function isWorkspaceLayoutEnabled(): boolean {
  return getPref<unknown>(WORKSPACE_LAYOUT_PREF) === true;
}

export function setWorkspaceLayoutEnabled(enabled: boolean): void {
  // Off is the default, so it clears the key rather than storing `false`.
  setPref(WORKSPACE_LAYOUT_PREF, enabled ? true : null);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

/** The preference, or null before it can be read (server render, the first
 *  client paint), so a caller can wait instead of flashing the other layout. */
export function useWorkspaceLayoutEnabled(): boolean | null {
  return useSyncExternalStore<boolean | null>(subscribe, isWorkspaceLayoutEnabled, () => null);
}
