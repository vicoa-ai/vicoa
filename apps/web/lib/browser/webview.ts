/** The parts of Electron's `<webview>` element the browser tab uses. It only
 *  exists in the desktop app, whose shell must allow each one it attaches
 *  (apps/desktop/src/browser-tabs.ts). */

export interface WebviewEvents {
  'did-attach': Event;
  'dom-ready': Event;
  'did-start-loading': Event;
  'did-stop-loading': Event;
  'did-navigate': Event & { url: string };
  'did-navigate-in-page': Event & { url: string; isMainFrame: boolean };
  'did-fail-load': Event & {
    errorCode: number;
    errorDescription: string;
    validatedURL: string;
    isMainFrame: boolean;
  };
  'page-title-updated': Event & { title: string };
  'found-in-page': Event & { result: { activeMatchOrdinal: number; matches: number } };
  'render-process-gone': Event;
  focus: Event;
}

export interface BrowserWebview extends HTMLElement {
  addEventListener<Type extends keyof WebviewEvents>(type: Type, listener: (event: WebviewEvents[Type]) => void): void;
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  loadURL(url: string): Promise<void>;
  getURL(): string;
  getWebContentsId(): number;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
  reloadIgnoringCache(): void;
  stop(): void;
  isDevToolsOpened(): boolean;
  openDevTools(): void;
  closeDevTools(): void;
  setZoomFactor(factor: number): void;
  getZoomFactor(): number;
  findInPage(text: string, options?: { forward?: boolean; findNext?: boolean }): number;
  stopFindInPage(action: 'clearSelection' | 'keepSelection' | 'activateSelection'): void;
}

declare global {
  interface HTMLElementTagNameMap {
    webview: BrowserWebview;
  }
}

/** Pages keep their own cookies and storage, apart from the app's: it is served
 *  from localhost too, where cookies don't tell one port from another. */
const PARTITION = 'persist:vicoa-browser';

/** Whether scrollbars take room beside the content here, rather than float over
 *  it: a mouse plugged into a Mac changes that while the app runs. */
export function scrollbarsTakeRoom(): boolean {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;visibility:hidden;width:50px;height:50px;overflow:scroll';
  document.body.append(probe);
  const takeRoom = probe.offsetWidth > probe.clientWidth;
  probe.remove();
  return takeRoom;
}

export function createWebview(url: string): BrowserWebview {
  const view = document.createElement('webview');
  view.setAttribute('partition', PARTITION);
  // Without it a page's `window.open` never reaches the shell, which decides.
  view.setAttribute('allowpopups', '');
  view.setAttribute('src', url);
  return view;
}
