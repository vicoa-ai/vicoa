/**
 * The pages of the renderer's browser tabs: each is a `<webview>` guest, which
 * runs whatever the web sends it, so it is kept apart from the app (its own
 * session, no preload, no Node).
 */
import {
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  session,
  shell,
  webContents,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type Session,
  type WebContents,
} from 'electron';
import * as net from 'node:net';
import {
  browserUserAgent,
  isContactUrl,
  isLoopbackHost,
  isPageUrl,
  loopbackEndpoint,
  parseChords,
  type Chord,
} from './browser-address';
import { PageErrors, type PageError } from './browser-errors';
import { cropTo, outlineAt, parseSpot, readElement, type ElementOutline, type PickedElement } from './browser-inspect';

const PARTITION = 'persist:vicoa-browser';
const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write']);
const MAX_ICON_BYTES = 200 * 1024;
const ICON_TIMEOUT_MS = 10_000;
const PROBE_TIMEOUT_MS = 1_000;
/** The app's thin scrollbar, in a grey that shows on light and dark pages. */
const SCROLLBAR_CSS = `
::-webkit-scrollbar { width: 8px; height: 8px; }
::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }
::-webkit-scrollbar-thumb { background-color: rgb(128 128 128 / 0.35); border-radius: 4px; }
::-webkit-scrollbar-thumb:hover { background-color: rgb(128 128 128 / 0.55); }
`;

type PageEvent =
  | ({ type: 'key'; pageId: number; key: string; repeat: boolean } & Chord)
  | { type: 'open-tab'; pageId: number; url: string; background: boolean }
  | { type: 'favicon'; pageId: number; icon: string }
  | { type: 'errors'; pageId: number; count: number };

interface Page {
  host: WebContents;
  mayHaveUnsentInput: boolean;
  downloads: number;
  errors: PageErrors;
}

const pages = new Map<number, Page>();
const takenKeysByHost = new WeakMap<WebContents, Chord[]>();

let browserSession: Session | null = null;

function getBrowserSession(): Session {
  if (browserSession !== null) return browserSession;
  const own = session.fromPartition(PARTITION);
  const electronUserAgent = own.getUserAgent();
  own.setUserAgent(browserUserAgent(electronUserAgent));
  // Google turns a sign-in away when the browser says it is Chrome and isn't.
  own.webRequest.onBeforeSendHeaders({ urls: ['https://accounts.google.com/*'] }, ({ requestHeaders }, callback) => {
    callback({ requestHeaders: { ...requestHeaders, 'User-Agent': electronUserAgent } });
  });
  own.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(ALLOWED_PERMISSIONS.has(permission));
  });
  own.setPermissionCheckHandler((_contents, permission) => ALLOWED_PERMISSIONS.has(permission));
  // A dev server signs its own certificate. -3 is Chromium's own verdict.
  own.setCertificateVerifyProc((request, callback) => callback(isLoopbackHost(request.hostname) ? 0 : -3));
  own.on('will-download', (_event, item, contents) => {
    const page = pages.get(contents.id);
    if (page === undefined) return;
    page.downloads += 1;
    item.once('done', () => {
      page.downloads -= 1;
    });
  });
  browserSession = own;
  return own;
}

function send(host: WebContents, event: PageEvent): void {
  if (!host.isDestroyed()) host.send('vicoa:browser-event', event);
}

export function allowBrowserTabs(host: WebContents): void {
  host.on('will-attach-webview', (event, webPreferences, params) => {
    if (params.partition !== PARTITION || !isPageUrl(params.src ?? '')) {
      event.preventDefault();
      return;
    }
    getBrowserSession();
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.nodeIntegrationInSubFrames = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    webPreferences.webviewTag = false;
    // Electron makes a webview see-through by default: a page that sets no
    // background would come out black in a screenshot.
    webPreferences.transparent = false;
  });
  host.on('did-attach-webview', (_event, guest) => setUpPage(host, guest));
}

function setUpPage(host: WebContents, guest: WebContents): void {
  const pageId = guest.id;
  const page: Page = { host, mayHaveUnsentInput: false, downloads: 0, errors: new PageErrors() };
  pages.set(pageId, page);
  guest.once('destroyed', () => pages.delete(pageId));

  guest.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const { code, key, meta, control: ctrl, alt, shift } = input;
    const taken = takenKeysByHost
      .get(host)
      ?.some((k) => k.code === code && k.meta === meta && k.ctrl === ctrl && k.alt === alt && k.shift === shift);
    if (taken === true) {
      event.preventDefault();
      send(host, { type: 'key', pageId, key, repeat: input.isAutoRepeat, code, meta, ctrl, alt, shift });
      return;
    }
    if ((key.length === 1 || key === 'Process') && !ctrl && !meta) page.mayHaveUnsentInput = true;
  });
  const reportErrors = (): void => send(host, { type: 'errors', pageId, count: page.errors.waiting });
  guest.on('did-navigate', () => {
    page.mayHaveUnsentInput = false;
    page.errors.clear();
    reportErrors();
  });
  guest.on('console-message', ({ level, message, sourceId, lineNumber }) => {
    if (level !== 'error') return;
    const before = page.errors.waiting;
    page.errors.add(message, sourceId, lineNumber);
    if (page.errors.waiting !== before) reportErrors();
  });
  guest.on('context-menu', (_event, params) => showContextMenu(host, guest, params));
  guest.on('will-prevent-unload', (event) => {
    if (confirmLeave(host)) event.preventDefault();
  });
  guest.on('page-favicon-updated', (_event, icons) => {
    const shown = guest.getURL();
    void loadIcon(icons).then((icon) => {
      if (icon !== null && !guest.isDestroyed() && guest.getURL() === shown) {
        send(host, { type: 'favicon', pageId, icon });
      }
    });
  });
  guardNavigation(guest);
  guest.setWindowOpenHandler((details) => {
    if (!isPageUrl(details.url)) {
      openContact(details.url);
      return { action: 'deny' };
    }
    // Sign-in windows and posted forms need the window they asked for: a tab
    // could neither answer the page that opened it nor carry the form.
    const needsWindow =
      details.postBody !== undefined ||
      details.url === 'about:blank' ||
      (details.disposition === 'new-window' && details.features !== '');
    if (needsWindow) return popupResponse();
    send(host, {
      type: 'open-tab',
      pageId,
      url: details.url,
      background: details.disposition === 'background-tab',
    });
    return { action: 'deny' };
  });
  guest.on('did-create-window', (popup) => setUpPopup(popup.webContents));
}

function popupResponse(): Electron.WindowOpenHandlerResponse {
  return {
    action: 'allow',
    overrideBrowserWindowOptions: {
      autoHideMenuBar: true,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false },
    },
  };
}

function setUpPopup(contents: WebContents): void {
  guardNavigation(contents);
  contents.setWindowOpenHandler((details) => {
    if (isPageUrl(details.url)) return popupResponse();
    openContact(details.url);
    return { action: 'deny' };
  });
  contents.on('did-create-window', (popup) => setUpPopup(popup.webContents));
}

function guardNavigation(contents: WebContents): void {
  contents.on('will-navigate', (event) => {
    if (isPageUrl(event.url)) return;
    event.preventDefault();
    openContact(event.url);
  });
}

function openContact(url: string): void {
  if (isContactUrl(url)) void shell.openExternal(url);
}

function confirmLeave(host: WebContents): boolean {
  const options = {
    type: 'question' as const,
    message: 'Leave this page?',
    detail: 'Changes you made may not be saved.',
    buttons: ['Leave', 'Stay'],
    defaultId: 0,
    cancelId: 1,
  };
  const win = BrowserWindow.fromWebContents(host);
  return (win === null ? dialog.showMessageBoxSync(options) : dialog.showMessageBoxSync(win, options)) === 0;
}

function showContextMenu(host: WebContents, guest: WebContents, params: ContextMenuParams): void {
  const groups: MenuItemConstructorOptions[][] = [];
  const { linkURL, editFlags } = params;
  if (/^https?:/i.test(linkURL)) {
    groups.push([
      {
        label: 'Open Link in New Tab',
        click: () => send(host, { type: 'open-tab', pageId: guest.id, url: linkURL, background: false }),
      },
      { label: 'Open Link in Default Browser', click: () => void shell.openExternal(linkURL) },
      { label: 'Copy Link Address', click: () => clipboard.writeText(linkURL) },
    ]);
  }
  if (params.mediaType === 'image') {
    groups.push([{ label: 'Copy Image', click: () => guest.copyImageAt(params.x, params.y) }]);
  }
  if (params.isEditable) {
    groups.push([
      { label: 'Cut', enabled: editFlags.canCut, click: () => guest.cut() },
      { label: 'Copy', enabled: editFlags.canCopy, click: () => guest.copy() },
      { label: 'Paste', enabled: editFlags.canPaste, click: () => guest.paste() },
    ]);
  } else if (params.selectionText.trim() !== '') {
    groups.push([{ label: 'Copy', click: () => guest.copy() }]);
  }
  if (groups.length === 0) {
    const history = guest.navigationHistory;
    groups.push([
      { label: 'Back', enabled: history.canGoBack(), click: () => history.goBack() },
      { label: 'Forward', enabled: history.canGoForward(), click: () => history.goForward() },
      { label: 'Reload', click: () => guest.reload() },
    ]);
  }
  groups.push([{ label: 'Inspect Element', click: () => guest.inspectElement(params.x, params.y) }]);
  const template = groups.flatMap((group, i) => (i === 0 ? group : [{ type: 'separator' as const }, ...group]));
  const win = BrowserWindow.fromWebContents(host);
  Menu.buildFromTemplate(template).popup(win === null ? {} : { window: win });
}

/** Loaded here rather than by the renderer, whose own cookies would go along to
 *  any server on localhost. */
async function loadIcon(urls: string[]): Promise<string | null> {
  for (const url of urls) {
    if (url.startsWith('data:image/')) {
      if (url.length <= MAX_ICON_BYTES) return url;
      continue;
    }
    if (!isPageUrl(url)) continue;
    try {
      const response = await getBrowserSession().fetch(url, { signal: AbortSignal.timeout(ICON_TIMEOUT_MS) });
      const type = response.headers.get('content-type')?.split(';', 1)[0] ?? '';
      if (!response.ok || !/^image\/[\w.+-]+$/.test(type)) continue;
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > 0 && bytes.length <= MAX_ICON_BYTES) return `data:${type};base64,${bytes.toString('base64')}`;
    } catch {
      // Unreachable or too slow: the next one, or the tab keeps its plain icon.
    }
  }
  return null;
}

function listens(url: string): Promise<boolean> {
  const endpoint = loopbackEndpoint(url);
  if (endpoint === null) return Promise.resolve(false);
  return new Promise((resolve) => {
    const socket = net.connect(endpoint);
    const settle = (up: boolean): void => {
      socket.destroy();
      resolve(up);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => settle(false));
    socket.once('connect', () => settle(true));
    socket.once('error', () => settle(false));
  });
}

function pageOf(sender: WebContents, id: unknown): { guest: WebContents; page: Page } | null {
  if (typeof id !== 'number') return null;
  const page = pages.get(id);
  const guest = webContents.fromId(id);
  return page !== undefined && guest !== undefined && page.host === sender ? { guest, page } : null;
}

export function registerBrowserTabsIpc(): void {
  ipcMain.on('vicoa:browser-set-keys', (event, raw: unknown) => {
    takenKeysByHost.set(event.sender, parseChords(raw));
  });
  ipcMain.on('vicoa:browser-style-scrollbars', (event, id: unknown) => {
    // As the user's style sheet: a page that styles its own keeps them.
    // Rejects only when the page is gone by then.
    pageOf(event.sender, id)?.guest.insertCSS(SCROLLBAR_CSS, { cssOrigin: 'user' }).catch(() => undefined);
  });
  ipcMain.handle('vicoa:browser-capture', async (event, id: unknown, area: unknown): Promise<Uint8Array | null> => {
    const found = pageOf(event.sender, id);
    if (found === null) return null;
    const image = await found.guest.capturePage();
    if (image.isEmpty()) return null;
    if (area === undefined) return image.toPNG();
    const crop = cropTo(area, image.getSize());
    return crop === null ? null : image.crop(crop).toPNG();
  });
  ipcMain.handle('vicoa:browser-outline-at', async (event, id: unknown, at: unknown): Promise<ElementOutline | null> => {
    const found = pageOf(event.sender, id);
    const spot = parseSpot(at);
    return found === null || spot === null ? null : outlineAt(found.guest, spot);
  });
  ipcMain.handle('vicoa:browser-read-element', async (event, id: unknown, at: unknown): Promise<PickedElement | null> => {
    const found = pageOf(event.sender, id);
    const spot = parseSpot(at);
    return found === null || spot === null ? null : readElement(found.guest, spot);
  });
  ipcMain.on('vicoa:browser-scroll', (event, id: unknown, x: unknown, y: unknown, deltaX: unknown, deltaY: unknown) => {
    const found = pageOf(event.sender, id);
    if (found === null || ![x, y, deltaX, deltaY].every(Number.isFinite)) return;
    const zoom = event.sender.getZoomFactor();
    found.guest.sendInputEvent({
      type: 'mouseWheel',
      x: Math.round(Number(x) * zoom),
      y: Math.round(Number(y) * zoom),
      deltaX: -Number(deltaX) * zoom,
      deltaY: -Number(deltaY) * zoom,
      hasPreciseScrollingDeltas: true,
      canScroll: true,
    });
  });
  ipcMain.handle('vicoa:browser-take-errors', (event, id: unknown): PageError[] => {
    const found = pageOf(event.sender, id);
    if (found === null) return [];
    const taken = found.page.errors.take();
    send(event.sender, { type: 'errors', pageId: found.guest.id, count: 0 });
    return taken;
  });
  ipcMain.handle('vicoa:browser-is-busy', (event, id: unknown): boolean => {
    const found = pageOf(event.sender, id);
    if (found === null) return false;
    return found.page.mayHaveUnsentInput || found.page.downloads > 0 || found.guest.isCurrentlyAudible();
  });
  ipcMain.handle('vicoa:browser-is-up', (_event, url: unknown) =>
    typeof url === 'string' ? listens(url) : false,
  );
}
