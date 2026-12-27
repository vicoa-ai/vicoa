/** Pure helpers for the system's notification switch, apart from Electron so check.ts can run them. */

/**
 * True when a notification's `failed` error says the user (or a policy) turned
 * notifications off. The text is Electron's own, for WPN_E_NOTIFICATION_DISABLED
 * and WPN_E_NOTIFICATION_TYPE_DISABLED:
 * https://github.com/electron/electron/blob/v43.1.0/shell/browser/notifications/win/windows_toast_notification.cc
 */
export function blockedByWindowsSettings(error: string): boolean {
  return error.includes('Settings prevent the notification');
}

/** Null on Linux, where there is no one page to open. */
export function notificationSettingsUrl(
  platform: NodeJS.Platform,
  osRelease: string,
  macBundleId: string,
): string | null {
  if (platform === 'win32') return 'ms-settings:notifications';
  if (platform !== 'darwin') return null;
  // darwin 22 == macOS 13 (Ventura), where the app-scoped Notifications
  // pane extension URL exists; earlier versions get the legacy pane.
  const darwinMajor = Number.parseInt(osRelease, 10);
  return Number.isFinite(darwinMajor) && darwinMajor >= 22
    ? `x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=${macBundleId}`
    : 'x-apple.systempreferences:com.apple.preference.notifications';
}
