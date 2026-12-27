'use client';

import { useEffect, useRef } from 'react';
import { appKeysInPages } from '@/lib/browser/app-keys';
import { chordsTakenFromPage, pageCommand } from '@/lib/browser/keys';
import {
  mountView,
  getPage,
  idOfPage,
  rereadZoom,
  runPageCommand,
  setNewErrorCount,
  setPageIcon,
  sweepPages,
  useBrowserPage,
  useLivePageIds,
  usePageViewport,
  viewOf,
  viewerOf,
} from '@/lib/browser/pages';
import { fitPage } from '@/lib/browser/page-width';
import { createWebview } from '@/lib/browser/webview';
import { getDesktopBrowserBridge, type BrowserPageEvent } from '@/lib/desktop-browser';
import { isMacPlatform, subscribeShortcuts } from '@/lib/desktop-shortcuts';
import { useBoxOverlay } from '@/lib/hooks/use-box-overlay';
import { cn } from '@/lib/utils';

const SWEEP_EVERY_MS = 60_000;

/**
 * The browser tabs' live pages, laid over the tab bodies that show them. They
 * can't be drawn inside those: moving a `<webview>` in the DOM loads its page
 * again. Mounted once, outside the routes, so pages outlive a route change.
 */
export function BrowserLayer() {
  const layerRef = useRef<HTMLDivElement>(null);
  const ids = useLivePageIds();
  usePageEvents();
  usePagesLetPointerThrough(layerRef);
  useWindowZoom(rereadZoom);
  useEffect(() => {
    const timer = setInterval(() => void sweepPages(), SWEEP_EVERY_MS);
    return () => clearInterval(timer);
  }, []);
  return (
    <div ref={layerRef} className="group/pages contents">
      {ids.map((id) => (
        <LivePage key={id} id={id} />
      ))}
    </div>
  );
}

function LivePage({ id }: { id: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const holderRef = useRef<HTMLDivElement>(null);
  const { box, tick } = usePageViewport(id);
  const { painted, width } = useBrowserPage(id);
  const style = useBoxOverlay(ref, box, tick);
  useEffect(() => {
    const holder = holderRef.current;
    const { url } = getPage(id);
    if (!holder || url === null) return;
    const view = createWebview(url);
    view.className = 'h-full w-full';
    return mountView(id, view, holder);
  }, [id]);
  return (
    <div
      ref={ref}
      style={style}
      // White, as pages that set no background of their own expect.
      className={cn('overflow-hidden bg-white group-data-[held]/pages:pointer-events-none', !painted && 'opacity-0')}
    >
      <div ref={holderRef} style={fitPage(width, typeof style.width === 'number' ? style.width : 0)} />
    </div>
  );
}

function replayAppShortcut(id: string, event: Extract<BrowserPageEvent, { type: 'key' }>): void {
  viewOf(id)?.dispatchEvent(
    new KeyboardEvent('keydown', {
      code: event.code,
      key: event.key,
      metaKey: event.meta,
      ctrlKey: event.ctrl,
      altKey: event.alt,
      shiftKey: event.shift,
      repeat: event.repeat,
      bubbles: true,
      cancelable: true,
    }),
  );
}

function onPageEvent(event: BrowserPageEvent): void {
  const id = idOfPage(event.pageId);
  if (id === null) return;
  if (event.type === 'favicon') {
    setPageIcon(id, event.icon);
    return;
  }
  if (event.type === 'errors') {
    setNewErrorCount(id, event.count);
    return;
  }
  if (event.type === 'open-tab') {
    viewerOf(id)?.openTab(event.url, event.background);
    return;
  }
  const command = pageCommand(event, isMacPlatform());
  if (command !== null) runPageCommand(id, command);
  else replayAppShortcut(id, event);
}

function useWindowZoom(onChange: () => void): void {
  useEffect(() => {
    let ratio = window.devicePixelRatio;
    const onResize = () => {
      if (window.devicePixelRatio === ratio) return;
      ratio = window.devicePixelRatio;
      onChange();
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [onChange]);
}

function usePageEvents(): void {
  useEffect(() => {
    const bridge = getDesktopBrowserBridge();
    if (!bridge) return;
    const mac = isMacPlatform();
    const publish = () => bridge.setKeys(chordsTakenFromPage(appKeysInPages(mac), mac));
    publish();
    const stopShortcuts = subscribeShortcuts(publish);
    const stopEvents = bridge.onEvent(onPageEvent);
    return () => {
      stopShortcuts();
      stopEvents();
    };
  }, []);
}

/** A `<webview>` swallows the pointer: a divider or a tab dragged over one would
 *  stop there. */
function usePagesLetPointerThrough(layerRef: React.RefObject<HTMLElement | null>): void {
  useEffect(() => {
    let dragging = false;
    const hold = () => layerRef.current?.toggleAttribute('data-held', true);
    const release = () => {
      dragging = false;
      layerRef.current?.toggleAttribute('data-held', false);
    };
    const onDragStart = () => {
      dragging = true;
      hold();
    };
    // A native drag cancels the pointer as it takes over.
    const onPointerCancel = () => {
      if (!dragging) release();
    };
    window.addEventListener('pointerdown', hold, true);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', onPointerCancel, true);
    window.addEventListener('dragstart', onDragStart, true);
    window.addEventListener('dragend', release, true);
    window.addEventListener('drop', release, true);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('pointerdown', hold, true);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', onPointerCancel, true);
      window.removeEventListener('dragstart', onDragStart, true);
      window.removeEventListener('dragend', release, true);
      window.removeEventListener('drop', release, true);
      window.removeEventListener('blur', release);
    };
  }, [layerRef]);
}
