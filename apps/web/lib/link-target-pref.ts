'use client';

/** Where a link in a chat or a terminal opens (Settings → General). A local
 *  server's page opens in Vicoa either way (`lib/browser/link-click.ts`). */

import { useSyncExternalStore } from 'react';
import { getPref, setPref } from './desktop-prefs';

export type LinkTarget = 'system' | 'vicoa';

const KEY = 'open-links-in';
const CHANGE_EVENT = 'vicoa:open-links-in';

export function linkTarget(): LinkTarget {
  return getPref<unknown>(KEY) === 'vicoa' ? 'vicoa' : 'system';
}

export function setLinkTarget(target: LinkTarget): void {
  setPref(KEY, target === 'system' ? null : target);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(listener: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, listener);
  return () => window.removeEventListener(CHANGE_EVENT, listener);
}

export function useLinkTarget(): LinkTarget {
  return useSyncExternalStore(subscribe, linkTarget, () => 'system');
}
