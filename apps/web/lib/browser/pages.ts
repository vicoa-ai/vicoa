/**
 * A page outlives the tab body that shows it (another tab in front, another
 * session in view), so its state and its `<webview>` are kept here:
 * `BrowserLayer` mounts the live ones, a tab body shows one while it is on
 * screen, and the ones nobody looks at are let go after a while, down to the
 * address they had.
 */

import { useSyncExternalStore } from 'react';
import { isLoopbackUrl, nextZoom, sameOrigin } from '@/lib/browser/address';
import { pageFailure, type PageFailure } from '@/lib/browser/failure';
import type { PageCommand } from '@/lib/browser/keys';
import type { PageWidth } from '@/lib/browser/page-width';
import { nextToRelease } from '@/lib/browser/release';
import { readSavedTabs, writeSavedTabs, type SavedTab } from '@/lib/browser/saved-tabs';
import { scrollbarsTakeRoom, type BrowserWebview, type WebviewEvents } from '@/lib/browser/webview';
import {
  getDesktopBrowserBridge,
  type DesktopBrowserBridge,
  type ElementOutline,
  type PageArea,
  type PageError,
  type PageSpot,
  type PickedElement,
} from '@/lib/desktop-browser';

export interface BrowserPage {
  url: string | null;
  title: string | null;
  icon: string | null;
  /** It has a `<webview>`. */
  live: boolean;
  painted: boolean;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  zoom: number;
  width: PageWidth | null;
  newErrorCount: number;
  failure: PageFailure | null;
  found: { active: number; total: number } | null;
  localhostIsThisComputer: boolean;
}

export interface PageViewer {
  focusAddress: () => void;
  openFind: () => void;
  pickElement: () => void;
  openTab: (url: string, background: boolean) => void;
  onFocus: () => void;
  onNavigate: () => void;
}

const BLANK: BrowserPage = {
  url: null,
  title: null,
  icon: null,
  live: false,
  painted: false,
  loading: false,
  canGoBack: false,
  canGoForward: false,
  zoom: 1,
  width: null,
  newErrorCount: 0,
  failure: null,
  found: null,
  localhostIsThisComputer: false,
};
const NOT_LIVE = {
  live: false,
  painted: false,
  loading: false,
  canGoBack: false,
  canGoForward: false,
  newErrorCount: 0,
  found: null,
} satisfies Partial<BrowserPage>;

const SWEEP_DELAY_MS = 2_000;
const FOCUS_RETRY_MS = 50;
const FOCUS_TRIES = 40;

const pages = new Map<string, BrowserPage>();
const views = new Map<string, { view: BrowserWebview; pageId: number | null }>();
const viewers = new Map<string, PageViewer>();
const viewports = new Map<string, HTMLElement>();
const hiddenAt = new Map<string, number>();
const listeners = new Set<() => void>();
let liveIds: readonly string[] = [];
let measureTick = 0;
let saved: Map<string, SavedTab> | null = null;

function savedTabs(): Map<string, SavedTab> {
  saved ??= readSavedTabs();
  return saved;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function changed(): void {
  for (const listener of listeners) listener();
}

export function getPage(id: string): BrowserPage {
  const known = pages.get(id);
  if (known) return known;
  const tab = savedTabs().get(id);
  const page = tab
    ? {
        ...BLANK,
        url: tab.url,
        title: tab.title,
        localhostIsThisComputer: tab.localhostIsThisComputer === true,
        width: tab.width ?? null,
      }
    : BLANK;
  pages.set(id, page);
  return page;
}

function patch(id: string, change: Partial<BrowserPage>): void {
  const before = getPage(id);
  const page = { ...before, ...change };
  pages.set(id, page);
  if (page.live !== before.live) {
    liveIds = page.live ? [...liveIds, id] : liveIds.filter((other) => other !== id);
  }
  if (
    page.url !== before.url ||
    page.title !== before.title ||
    page.localhostIsThisComputer !== before.localhostIsThisComputer ||
    page.width !== before.width
  ) {
    save(id, page);
  }
  changed();
}

function save(id: string, page: BrowserPage): void {
  if (page.url === null) return;
  savedTabs().set(id, {
    url: page.url,
    title: page.title,
    savedAt: Date.now(),
    ...(page.localhostIsThisComputer ? { localhostIsThisComputer: true } : {}),
    ...(page.width ? { width: page.width } : {}),
  });
  writeSavedTabs(savedTabs());
}

export function useBrowserPage(id: string): BrowserPage {
  return useSyncExternalStore(
    subscribe,
    () => getPage(id),
    () => BLANK,
  );
}

const NO_IDS: readonly string[] = [];

export function useLivePageIds(): readonly string[] {
  return useSyncExternalStore(
    subscribe,
    () => liveIds,
    () => NO_IDS,
  );
}

export function usePageViewport(id: string): { box: HTMLElement | null; tick: number } {
  const box = useSyncExternalStore(
    subscribe,
    () => viewports.get(id) ?? null,
    () => null,
  );
  const tick = useSyncExternalStore(
    subscribe,
    () => measureTick,
    () => 0,
  );
  return { box, tick };
}

export function remeasurePages(): void {
  measureTick += 1;
  changed();
}

export function attachPageViewport(id: string, el: HTMLElement | null): void {
  if ((viewports.get(id) ?? null) === el) return;
  if (el) viewports.set(id, el);
  else viewports.delete(id);
  changed();
}

// ── Opening and closing ──────────────────────────────────────────────────────

/** A page that isn't live is loaded once a tab body shows it (`loadPage`). */
export function openPage(id: string, url: string): void {
  const page = getPage(id);
  const entry = views.get(id);
  if (page.live && entry) {
    // `src` is all there is until the view is attached.
    if (entry.pageId === null) entry.view.setAttribute('src', url);
    else void entry.view.loadURL(url).catch(() => undefined); // Reported as `did-fail-load`.
    patch(id, { url, loading: true });
    return;
  }
  const elsewhere = page.url === null || !sameOrigin(page.url, url);
  patch(id, { url, failure: null, ...(elsewhere ? { title: null, icon: null } : {}) });
}

export function loadPage(id: string): void {
  if (getPage(id).url === null) return;
  patch(id, { live: true, loading: true, failure: null });
  sweepSoon();
}

export function releasePage(id: string): void {
  if (getPage(id).live) patch(id, NOT_LIVE);
}

export function openLocalhostOnThisComputer(id: string): void {
  patch(id, { localhostIsThisComputer: true });
}

export function closePage(id: string): void {
  releasePage(id);
  pages.delete(id);
  hiddenAt.delete(id);
  if (savedTabs().delete(id)) writeSavedTabs(savedTabs());
}

export function showPage(id: string, viewer: PageViewer): () => void {
  viewers.set(id, viewer);
  hiddenAt.delete(id);
  return () => {
    if (viewers.get(id) !== viewer) return;
    viewers.delete(id);
    hiddenAt.set(id, Date.now());
    sweepSoon();
  };
}

// ── Letting go of pages nobody looks at ──────────────────────────────────────

let sweeping = false;
let sweepTimer: ReturnType<typeof setTimeout> | null = null;

function sweepSoon(): void {
  if (sweepTimer !== null) clearTimeout(sweepTimer);
  sweepTimer = setTimeout(() => {
    sweepTimer = null;
    void sweepPages();
  }, SWEEP_DELAY_MS);
}

export async function sweepPages(): Promise<void> {
  if (sweeping) return;
  sweeping = true;
  try {
    const spared = new Set<string>();
    for (;;) {
      const live = liveIds.map((id) => ({ id, hiddenAt: viewers.has(id) ? null : (hiddenAt.get(id) ?? Date.now()) }));
      const id = nextToRelease(live, Date.now(), spared);
      if (id === null) return;
      const pageId = views.get(id)?.pageId ?? null;
      const busy = pageId !== null && (await getDesktopBrowserBridge()?.isBusy(pageId)) === true;
      // It may have been shown while the shell answered.
      if (busy || viewers.has(id)) spared.add(id);
      else releasePage(id);
    }
  } finally {
    sweeping = false;
  }
}

// ── The page itself ──────────────────────────────────────────────────────────

export function mountView(id: string, view: BrowserWebview, holder: HTMLElement): () => void {
  const entry: { view: BrowserWebview; pageId: number | null } = { view, pageId: null };
  views.set(id, entry);
  const history = () => ({ canGoBack: view.canGoBack(), canGoForward: view.canGoForward() });
  // A view that was let go still reports its end.
  const on = <Type extends keyof WebviewEvents>(type: Type, handle: (event: WebviewEvents[Type]) => void) =>
    view.addEventListener(type, (event) => {
      if (views.get(id) === entry) handle(event);
    });

  on('did-attach', () => {
    entry.pageId = view.getWebContentsId();
  });
  on('did-start-loading', () => patch(id, { loading: true }));
  on('did-stop-loading', () => patch(id, { loading: false, ...history() }));
  on('did-navigate', ({ url }) => {
    // Floating ones are thin already, and styled they would take room.
    if (scrollbarsTakeRoom()) getDesktopBrowserBridge()?.styleScrollbars(view.getWebContentsId());
    const before = getPage(id);
    const elsewhere = before.url === null || !sameOrigin(before.url, url);
    patch(id, {
      url,
      painted: true,
      failure: null,
      found: null,
      zoom: view.getZoomFactor(),
      ...(elsewhere ? { icon: null, title: null } : {}),
      ...history(),
    });
    viewers.get(id)?.onNavigate();
  });
  on('did-navigate-in-page', ({ url, isMainFrame }) => {
    if (isMainFrame) patch(id, { url, ...history() });
  });
  on('did-fail-load', ({ errorCode, errorDescription, validatedURL, isMainFrame }) => {
    // -3: given up for another navigation, a download, or Stop.
    if (!isMainFrame || errorCode === -3) return;
    patch(id, {
      url: validatedURL || getPage(id).url,
      failure: pageFailure(errorCode, errorDescription, validatedURL),
      loading: false,
    });
  });
  on('page-title-updated', ({ title }) => patch(id, { title }));
  on('found-in-page', ({ result }) => {
    patch(id, { found: { active: result.activeMatchOrdinal, total: result.matches } });
  });
  on('render-process-gone', () => {
    patch(id, { ...NOT_LIVE, failure: { kind: 'crashed', title: 'This page crashed' } });
  });
  on('focus', () => viewers.get(id)?.onFocus());

  holder.appendChild(view);
  return () => {
    if (views.get(id) === entry) views.delete(id);
    view.remove();
  };
}

function attachedView(id: string): BrowserWebview | null {
  const entry = views.get(id);
  return entry && entry.pageId !== null ? entry.view : null;
}

export function idOfPage(pageId: number): string | null {
  for (const [id, entry] of views) if (entry.pageId === pageId) return id;
  return null;
}

export function viewOf(id: string): BrowserWebview | null {
  return views.get(id)?.view ?? null;
}

export function viewerOf(id: string): PageViewer | null {
  return viewers.get(id) ?? null;
}

export function setPageIcon(id: string, icon: string): void {
  patch(id, { icon });
}

export function runPageCommand(id: string, command: PageCommand): void {
  const viewer = viewers.get(id);
  if (command === 'address') return viewer?.focusAddress();
  if (command === 'find') {
    if (getPage(id).painted && !getPage(id).failure) viewer?.openFind();
    return;
  }
  if (command === 'pick') {
    if (getPage(id).painted && !getPage(id).failure) viewer?.pickElement();
    return;
  }
  const page = getPage(id);
  const view = attachedView(id);
  if (!view) {
    // Nothing live to act on: Reload is still a way to open the page again.
    if ((command === 'reload' || command === 'hard-reload') && page.url !== null) loadPage(id);
    return;
  }
  const setZoom = (zoom: number) => {
    view.setZoomFactor(zoom);
    patch(id, { zoom });
  };
  switch (command) {
    case 'reload':
    case 'hard-reload':
      // The view's own reload would reload the error page.
      if (page.failure && page.url) openPage(id, page.url);
      else if (command === 'reload') view.reload();
      else view.reloadIgnoringCache();
      return;
    case 'back':
      if (view.canGoBack()) view.goBack();
      return;
    case 'forward':
      if (view.canGoForward()) view.goForward();
      return;
    case 'zoom-in':
      return setZoom(nextZoom(view.getZoomFactor(), 'in'));
    case 'zoom-out':
      return setZoom(nextZoom(view.getZoomFactor(), 'out'));
    case 'zoom-reset':
      return setZoom(1);
    case 'devtools':
      if (view.isDevToolsOpened()) view.closeDevTools();
      else view.openDevTools();
  }
}

/** A `<webview>` follows the zoom of the window it is in. */
export function rereadZoom(): void {
  for (const id of liveIds) {
    const view = attachedView(id);
    if (view) patch(id, { zoom: view.getZoomFactor() });
  }
}

export function stopPage(id: string): void {
  attachedView(id)?.stop();
  patch(id, { loading: false });
}

export function findInPage(id: string, text: string, step: 'first' | 'next' | 'previous'): void {
  if (!text) {
    stopFinding(id);
    return;
  }
  attachedView(id)?.findInPage(text, { findNext: step === 'first', forward: step !== 'previous' });
}

export function stopFinding(id: string): void {
  attachedView(id)?.stopFindInPage('keepSelection');
  patch(id, { found: null });
}

export async function capturePage(id: string, area?: PageArea): Promise<File | null> {
  const pageId = views.get(id)?.pageId ?? null;
  if (pageId === null) return null;
  const png = await getDesktopBrowserBridge()?.capture(pageId, area);
  if (!png) return null;
  const host = getPage(id).url?.replace(/^https?:\/\//i, '').split(/[/?#]/, 1)[0] || 'page';
  return new File([png], `${host.replace(/[^a-z0-9.-]+/gi, '-')}.png`, { type: 'image/png' });
}

export function setPageWidth(id: string, width: PageWidth | null): void {
  patch(id, { width });
}

export function setNewErrorCount(id: string, newErrorCount: number): void {
  patch(id, { newErrorCount });
}

/** Tries for a while: a tab just opened isn't on screen yet. */
export function focusPage(id: string): void {
  const attempt = (triesLeft: number) => {
    const viewer = viewers.get(id);
    if (viewer && getPage(id).url === null) {
      viewer.focusAddress();
      return;
    }
    const view = views.get(id)?.view;
    view?.focus();
    if (view && document.activeElement === view) return;
    if (triesLeft > 0) setTimeout(() => attempt(triesLeft - 1), FOCUS_RETRY_MS);
  };
  setTimeout(() => attempt(FOCUS_TRIES), 0);
}

export function takesLinkTo(id: string, url: string): boolean {
  const shown = getPage(id).url;
  if (shown === null) return false;
  return shown === url || (isLoopbackUrl(url) && sameOrigin(shown, url));
}

// ── Reading the page ─────────────────────────────────────────────────────────

/** A page that navigates while it is asked never answers. */
const ANSWER_TIMEOUT_MS = 2_000;

async function ask<Answer>(
  id: string,
  question: (bridge: DesktopBrowserBridge, pageId: number) => Promise<Answer>,
): Promise<Answer | null> {
  const pageId = views.get(id)?.pageId ?? null;
  const bridge = getDesktopBrowserBridge();
  if (pageId === null || bridge === null) return null;
  const unanswered = new Promise<null>((resolve) => setTimeout(() => resolve(null), ANSWER_TIMEOUT_MS));
  // Rejects when the page is gone by then, which is no answer either.
  return Promise.race([question(bridge, pageId).catch(() => null), unanswered]);
}

export function outlineAt(id: string, spot: PageSpot): Promise<ElementOutline | null> {
  return ask(id, (bridge, pageId) => bridge.outlineAt(pageId, spot));
}

export function readElement(id: string, spot: PageSpot): Promise<PickedElement | null> {
  return ask(id, (bridge, pageId) => bridge.readElement(pageId, spot));
}

export async function takePageErrors(id: string): Promise<PageError[]> {
  return (await ask(id, (bridge, pageId) => bridge.takeErrors(pageId))) ?? [];
}

export function scrollPage(id: string, x: number, y: number, deltaX: number, deltaY: number): void {
  const pageId = views.get(id)?.pageId ?? null;
  if (pageId !== null) getDesktopBrowserBridge()?.scroll(pageId, x, y, deltaX, deltaY);
}
