/** The desktop shell's bridge for browser tabs (`vicoaDesktopBrowser`, documented
 *  in apps/desktop/src/preload.ts). Absent on the web and in an older shell,
 *  where there is no browser tab. */

import type { Chord } from '@/lib/browser/keys';

/** A point as a fraction of the page's view, and how many parents up from the
 *  element there. */
export interface PageSpot {
  x: number;
  y: number;
  up: number;
}

/** Fractions of the page's view. */
export interface PageArea {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ElementOutline {
  tag: string;
  /** In the page's pixels. */
  width: number;
  height: number;
  area: PageArea;
  /** `PageSpot.up`, no further than there are parents. */
  up: number;
}

export interface PickedElement extends ElementOutline {
  label: string;
  selector: string;
  html: string;
  css: string;
  /** The closest first; empty unless a development build says. */
  components: string[];
  source: string | null;
}

export interface PageError {
  text: string;
  /** `file:line`, or empty. */
  at: string;
  count: number;
}

export type BrowserPageEvent =
  /** A key taken from the page before it saw it (`setKeys`). */
  | ({ type: 'key'; pageId: number; key: string; repeat: boolean } & Chord)
  | { type: 'open-tab'; pageId: number; url: string; background: boolean }
  /** Its icon, as a data URL. */
  | { type: 'favicon'; pageId: number; icon: string }
  /** How many console errors wait to be taken (`takeErrors`). */
  | { type: 'errors'; pageId: number; count: number };

export interface DesktopBrowserBridge {
  setKeys: (keys: Chord[]) => void;
  onEvent: (listener: (event: BrowserPageEvent) => void) => () => void;
  styleScrollbars: (pageId: number) => void;
  capture: (pageId: number, area?: PageArea) => Promise<Uint8Array<ArrayBuffer> | null>;
  outlineAt: (pageId: number, spot: PageSpot) => Promise<ElementOutline | null>;
  readElement: (pageId: number, spot: PageSpot) => Promise<PickedElement | null>;
  scroll: (pageId: number, x: number, y: number, deltaX: number, deltaY: number) => void;
  takeErrors: (pageId: number) => Promise<PageError[]>;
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
