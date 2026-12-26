/** The desktop shell's bridge for browser tabs (`vicoaDesktopBrowser`, documented
 *  in apps/desktop/src/preload.ts). Absent on the web and in an older shell,
 *  where there is no browser tab. */

import type { Chord } from '@/lib/browser/keys';

export type BrowserPageEvent =
  /** A key taken from the page before it saw it (`setKeys`). */
  | ({ type: 'key'; pageId: number; key: string; repeat: boolean } & Chord)
  | { type: 'open-tab'; pageId: number; url: string; background: boolean }
  /** Its icon, as a data URL. */
  | { type: 'favicon'; pageId: number; icon: string };

export interface DesktopBrowserBridge {
  setKeys: (keys: Chord[]) => void;
  onEvent: (listener: (event: BrowserPageEvent) => void) => () => void;
  styleScrollbars: (pageId: number) => void;
  capture: (pageId: number) => Promise<Uint8Array<ArrayBuffer> | null>;
  isBusy: (pageId: number) => Promise<boolean>;
  isUp: (url: string) => Promise<boolean>;
}

declare global {
  interface Window {
    vicoaDesktopBrowser?: DesktopBrowserBridge;
  }
}

export function getDesktopBrowserBridge(): DesktopBrowserBridge | null {
  if (typeof window === 'undefined') return null;
  return window.vicoaDesktopBrowser ?? null;
}
