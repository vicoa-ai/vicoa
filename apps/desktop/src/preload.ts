/**
 * Preload bridge (contextIsolation on, sandboxed).
 *
 * Config injection uses a single synchronous IPC call at preload init instead
 * of `additionalArguments` because:
 *  1. The config is dynamic: the login handoff restarts the daemon and flips
 *     mode local->cloud, then reloads the window — preload re-runs and pulls
 *     fresh config. additionalArguments are frozen at BrowserWindow creation,
 *     which would force a full window re-create on every auth change.
 *  2. additionalArguments land on the renderer's process command line, which
 *     is visible to every local user via `ps` — the nonce is a bearer secret
 *     and must stay off the process table.
 * The one-time sendSync costs a single main-process round trip per document
 * load, before any page script runs — negligible.
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { DaemonFailure, DaemonStatus } from './daemon-manager';

interface DesktopConfig {
  mode: 'local' | 'cloud';
  wsUrl: string;
  apiBase: string;
  token: string;
  /** Self-hosted cloud endpoints; absent unless the user configured them. */
  cloudApiBase?: string;
  cloudWsUrl?: string;
}

interface AuthResult {
  ok: boolean;
  error?: string;
}

const config = ipcRenderer.sendSync('vicoa:get-desktop-config') as DesktopConfig;

contextBridge.exposeInMainWorld('__VICOA_DESKTOP__', config);

// Static platform tag ('darwin' | 'win32' | 'linux' | …) so the renderer can
// draw the Windows custom title bar without a main round trip. `process.platform`
// is available even in a sandboxed preload.
contextBridge.exposeInMainWorld('__VICOA_PLATFORM__', process.platform);

// Which title bar this window was created with: 'mac' (native frame + traffic
// lights), 'custom' (frameless — the renderer draws min/max/close) or 'system'
// (the desktop environment's decorations). The renderer draws its chrome from
// THIS, not from the platform: on Linux the user chooses between a Vicoa-drawn
// title bar and their DE's. See window.ts windowChrome().
contextBridge.exposeInMainWorld(
  '__VICOA_WINDOW_CHROME__',
  (() => {
    try {
      return ipcRenderer.sendSync('vicoa:get-window-chrome') as string;
    } catch {
      return process.platform === 'darwin' ? 'mac' : 'custom';
    }
  })(),
);

// User preferences snapshot (userData/settings.json). Read synchronously at
// preload init — same pattern as the config above — so renderer code can
// read prefs without an async round trip. Writes go through the bridge.
const initialSettings = ipcRenderer.sendSync('vicoa:get-settings') as Record<string, unknown>;
contextBridge.exposeInMainWorld('__VICOA_SETTINGS__', initialSettings);

contextBridge.exposeInMainWorld('vicoaDesktopSettings', {
  /** Persist a preference (null deletes it). Fire-and-forget semantics. */
  set: (key: string, value: unknown): Promise<void> =>
    ipcRenderer.invoke('vicoa:settings-set', key, value),
});

// File-path bridge: Electron ≥ 32 dropped `File.path`, so drag-drop uses
// `webUtils.getPathForFile` to resolve a dropped folder/file to its absolute
// on-disk path. Called synchronously in the renderer during the drop event.
contextBridge.exposeInMainWorld('vicoaDesktopFiles', {
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),
});

contextBridge.exposeInMainWorld('vicoaDesktopShell', {
  /** Native directory picker; resolves to the chosen absolute path or null. */
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('vicoa:pick-folder'),
});

// Install-the-`vicoa`-command bridge (see src/cli-link.ts). Exposes the CLI the
// app already bundles on the user's shell PATH. Present on every desktop build.
interface CliLinkStatus {
  installed: boolean;
  foreign: boolean;
  available: boolean;
  path: string;
  version: string | null;
}
interface CliInstallResult {
  ok: boolean;
  path: string;
  message: string;
  detail: string;
}
contextBridge.exposeInMainWorld('vicoaDesktopCli', {
  /** Current install state of the `vicoa` terminal command. */
  getStatus: (): Promise<CliLinkStatus> => ipcRenderer.invoke('vicoa:cli-status'),
  /** Install/refresh the command; resolves to a result with a PATH hint. */
  install: (): Promise<CliInstallResult> => ipcRenderer.invoke('vicoa:cli-install'),
});

contextBridge.exposeInMainWorld('vicoaDesktopWindow', {
  /** Minimize the window (Windows custom title bar). */
  minimize: (): void => ipcRenderer.send('vicoa:window-minimize'),
  /** Toggle maximize/restore (Windows custom title bar). */
  toggleMaximize: (): void => ipcRenderer.send('vicoa:window-maximize-toggle'),
  /** Current maximize state, for the initial button icon. */
  isMaximized: (): Promise<boolean> => ipcRenderer.invoke('vicoa:window-is-maximized'),
  /** Close the window (quits on Windows/Linux). */
  close: (): void => ipcRenderer.send('vicoa:window-close'),
  /** Pop the application menu (Edit/View/Window) at the cursor — the ··· button. */
  popupMenu: (): void => ipcRenderer.send('vicoa:menu-popup'),
  /**
   * Subscribe to OS maximize-state changes (snap, double-click, keyboard) so the
   * renderer's maximize/restore icon stays in sync. Returns an unsubscribe fn.
   */
  onMaximizeChanged: (cb: (isMaximized: boolean) => void): (() => void) => {
    const listener = (_event: unknown, isMaximized: boolean): void => cb(isMaximized);
    ipcRenderer.on('vicoa:window-maximize-changed', listener);
    return () => {
      ipcRenderer.removeListener('vicoa:window-maximize-changed', listener);
    };
  },
});

contextBridge.exposeInMainWorld('vicoaDesktopNotifications', {
  /**
   * Show a native notification for a session status transition. Fire-and-
   * forget: main validates the payload, shows the banner, and handles the
   * click (focus/re-show the window, then navigate to the session).
   */
  notify: (payload: { instanceId: string; title: string; body: string }): void => {
    ipcRenderer.send('vicoa:notify', payload);
  },
  /** Mirror the count of sessions awaiting input onto the dock badge. */
  setBadgeCount: (count: number): void => {
    ipcRenderer.send('vicoa:set-badge-count', count);
  },
  /** Open the system's notification settings (macOS and Windows; no-op on Linux). */
  openNotificationSettings: (): Promise<void> =>
    ipcRenderer.invoke('vicoa:open-notification-settings'),
  /**
   * Whether the system lets the app show notifications: 'authorized' |
   * 'denied' | 'not-determined' | 'unknown', or null when that can't be known.
   * macOS answers through the bundled UNUserNotificationCenter helper (absent
   * in dev), Windows by what happened to the last notification, Linux never.
   */
  getAuthorizationStatus: (): Promise<string | null> =>
    ipcRenderer.invoke('vicoa:notification-status'),
  /**
   * Called when a notification's outcome changes that status (Windows only).
   * Returns an unsubscribe function.
   */
  onAuthorizationChange: (cb: () => void): (() => void) => {
    const listener = (): void => cb();
    ipcRenderer.on('vicoa:notification-status-changed', listener);
    return () => {
      ipcRenderer.removeListener('vicoa:notification-status-changed', listener);
    };
  },
  /**
   * Subscribe to in-app navigation requests from notification clicks. The
   * callback receives a renderer route path (e.g. /dashboard/sessions/<id>).
   * Requests that arrived before a renderer was listening are replayed on
   * subscribe. Returns an unsubscribe function.
   */
  onNavigate: (cb: (path: string) => void): (() => void) => {
    const listener = (_event: unknown, navPath: string): void => cb(navPath);
    ipcRenderer.on('vicoa:navigate', listener);
    ipcRenderer.send('vicoa:navigate-subscribe');
    return () => {
      ipcRenderer.removeListener('vicoa:navigate', listener);
    };
  },
});

contextBridge.exposeInMainWorld('vicoaDesktopAuth', {
  /** Persist a freshly minted API key; daemon restarts in cloud mode and the window reloads. */
  setApiKey: (key: string): Promise<AuthResult> => ipcRenderer.invoke('vicoa:set-api-key', key),
  /** Drop the stored key; daemon restarts with --local-only and the window reloads. */
  signOut: (): Promise<AuthResult> => ipcRenderer.invoke('vicoa:sign-out'),
  /**
   * Subscribe to vicoa:// deep links (e.g. the OAuth callback
   * `vicoa://auth/callback?...`). The callback receives the FULL url string.
   * Returns an unsubscribe function. Deep links that arrived before this
   * subscription (cold start / mid-reload) are replayed on subscribe, so a
   * callback is never missed.
   */
  onDeepLink: (cb: (url: string) => void): (() => void) => {
    const listener = (_event: unknown, url: string): void => cb(url);
    ipcRenderer.on('vicoa:deep-link', listener);
    // Tell main we're listening so it drains any buffered deep links to us.
    ipcRenderer.send('vicoa:deep-link-subscribe');
    return () => {
      ipcRenderer.removeListener('vicoa:deep-link', listener);
    };
  },
  /**
   * Open a URL in the user's default browser (the OAuth authorize step, or any
   * external link). Only http(s) and vicoa: URLs are honored. Resolves when the
   * OS opener has been invoked.
   */
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('vicoa:open-external', url),
});

// The browser tab's pages (see src/browser-tabs.ts).
contextBridge.exposeInMainWorld('vicoaDesktopBrowser', {
  /** The keys its pages give up, each reported as a `key` event instead. */
  setKeys: (keys: unknown[]): void => ipcRenderer.send('vicoa:browser-set-keys', keys),
  onEvent: (cb: (event: unknown) => void): (() => void) => {
    const listener = (_event: unknown, pageEvent: unknown): void => cb(pageEvent);
    ipcRenderer.on('vicoa:browser-event', listener);
    return () => {
      ipcRenderer.removeListener('vicoa:browser-event', listener);
    };
  },
  /** Give the document the page shows now the app's thin scrollbars. */
  styleScrollbars: (pageId: number): void => ipcRenderer.send('vicoa:browser-style-scrollbars', pageId),
  /** What the page shows, or an area of it in fractions of its view, as PNG
   *  bytes; null when there is nothing to capture. */
  capture: (pageId: number, area?: unknown): Promise<Uint8Array | null> =>
    ipcRenderer.invoke('vicoa:browser-capture', pageId, area),
  /** The element at a spot (src/browser-inspect.ts): where it is, for a highlight. */
  outlineAt: (pageId: number, spot: unknown): Promise<unknown> =>
    ipcRenderer.invoke('vicoa:browser-outline-at', pageId, spot),
  /** The same element, with what an agent needs to find it in the code. */
  readElement: (pageId: number, spot: unknown): Promise<unknown> =>
    ipcRenderer.invoke('vicoa:browser-read-element', pageId, spot),
  /** Turn the wheel over the page. `x` and `y` are pixels from the top left of
   *  its box on screen. */
  scroll: (pageId: number, x: number, y: number, deltaX: number, deltaY: number): void =>
    ipcRenderer.send('vicoa:browser-scroll', pageId, x, y, deltaX, deltaY),
  /** The console errors an `errors` event counted, each handed over once. */
  takeErrors: (pageId: number): Promise<unknown> => ipcRenderer.invoke('vicoa:browser-take-errors', pageId),
  /** It plays sound, downloads something, or was typed in. */
  isBusy: (pageId: number): Promise<boolean> => ipcRenderer.invoke('vicoa:browser-is-busy', pageId),
  /** Something listens at this address of this computer. */
  isUp: (url: string): Promise<boolean> => ipcRenderer.invoke('vicoa:browser-is-up', url),
});

// Auto-update bridge (see src/updater.ts + lib/desktop-updates.ts). Present on
// every desktop build; the underlying checks only do real work when packaged.
type UpdateStatus =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'available'; version: string }
  | { state: 'not-available' }
  | { state: 'downloading'; percent: number; version: string }
  | { state: 'downloaded'; version: string }
  | { state: 'error'; message: string };

interface DaemonCloudState {
  daemon: DaemonStatus;
  status: string | null;
  detail: string;
  failure: DaemonFailure | null;
  error: string;
  retryingAfterTimeout: boolean;
}

/**
 * The daemon and its cloud link, so the renderer can draw a Vicoa dialog for a
 * refused one instead of Electron drawing a native box in its own chrome, and
 * can tell a daemon that is starting from one that stopped.
 */
contextBridge.exposeInMainWorld('vicoaDesktopDaemon', {
  /** Synchronous snapshot for first paint (main holds the latest state). */
  getCloudState: (): DaemonCloudState =>
    ipcRenderer.sendSync('vicoa:daemon-cloud-get') as DaemonCloudState,
  /** Subscribe to pushes from main. Returns an unsubscribe function. */
  onCloudState: (cb: (state: DaemonCloudState) => void): (() => void) => {
    const listener = (_event: unknown, state: DaemonCloudState): void => cb(state);
    ipcRenderer.on('vicoa:daemon-cloud-state', listener);
    return () => {
      ipcRenderer.removeListener('vicoa:daemon-cloud-state', listener);
    };
  },
  /** Restart the daemon — the retry behind the dialog's "Try again". */
  restart: (): Promise<boolean> => ipcRenderer.invoke('vicoa:daemon-restart') as Promise<boolean>,
});

contextBridge.exposeInMainWorld('vicoaDesktopUpdates', {
  /** Synchronous snapshot for first paint (main holds the latest status). */
  getStatus: (): UpdateStatus => ipcRenderer.sendSync('vicoa:update-get-status') as UpdateStatus,
  /** The running app version (electron/package.json). */
  getVersion: (): Promise<string> => ipcRenderer.invoke('vicoa:update-get-version'),
  /** Trigger a check now; resolves to the resulting status. */
  check: (): Promise<UpdateStatus> => ipcRenderer.invoke('vicoa:update-check'),
  /** Start downloading the available update (progress arrives via onStatus). */
  download: (): Promise<void> => ipcRenderer.invoke('vicoa:update-download'),
  /** Quit and install the downloaded update, then relaunch. */
  quitAndInstall: (): Promise<void> => ipcRenderer.invoke('vicoa:update-quit-and-install'),
  /** Subscribe to status pushes from main. Returns an unsubscribe function. */
  onStatus: (cb: (status: UpdateStatus) => void): (() => void) => {
    const listener = (_event: unknown, status: UpdateStatus): void => cb(status);
    ipcRenderer.on('vicoa:update-status', listener);
    return () => {
      ipcRenderer.removeListener('vicoa:update-status', listener);
    };
  },
});
