/**
 * Desktop onboarding progress flags.
 *
 * Three independent milestones, all per-install:
 *
 *  - INTRO   — the pre-auth welcome/value slides. Seen once, then the app rests
 *              on /desktop-welcome (sign-in) on every later signed-out launch.
 *  - SETUP   — the post-auth color scheme choice and agent scan. Done once, then
 *              the app goes straight to /dashboard.
 *  - PAYWALL — the plan offer, which setup only arms. Shown once, as the upgrade
 *              dialog, on the first launch after a message was sent. An install
 *              that finished setup before this existed was never armed, so it
 *              is never asked.
 *
 * Per-install (localStorage) rather than per-user (backend) is deliberate: the
 * scan half of setup is inherently about *this machine*, and keeping the flags
 * local means the flow ships without a schema change. The cost is that a
 * reinstall re-onboards — which for the scan is arguably correct.
 *
 * Every read fails to `false`. Re-showing the intro is a mildly annoying
 * failure; locking someone out of it is not.
 */

export const DESKTOP_INTRO_KEY = 'vicoa_desktop_intro_v1_seen';
export const DESKTOP_SETUP_KEY = 'vicoa_desktop_setup_v1_done';
/** Armed when setup finishes; cleared the moment the offer is shown or no longer applies. */
export const DESKTOP_PAYWALL_PENDING_KEY = 'vicoa_desktop_paywall_v1_pending';
/** Set by `trackFirstMessageSent` (lib/desktop-telemetry.ts) on the first message sent from this install. */
export const FIRST_DESKTOP_MESSAGE_KEY = 'vicoa:first_desktop_message_sent';

function readFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === 'true';
  } catch {
    // localStorage can throw (private mode, disabled storage, quota). Treat an
    // unreadable flag as "not done" so the step simply runs again.
    return false;
  }
}

function writeFlag(key: string): void {
  try {
    window.localStorage.setItem(key, 'true');
  } catch {
    // Non-fatal: the step replays next launch. Blocking the user on a storage
    // write would be a far worse outcome than repeating the intro.
  }
}

function removeFlag(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Non-fatal: a flag that can't be cleared is read again next launch.
  }
}

export function hasSeenDesktopIntro(): boolean {
  return readFlag(DESKTOP_INTRO_KEY);
}

export function markDesktopIntroSeen(): void {
  writeFlag(DESKTOP_INTRO_KEY);
}

export function hasCompletedDesktopSetup(): boolean {
  return readFlag(DESKTOP_SETUP_KEY);
}

export function markDesktopSetupDone(): void {
  writeFlag(DESKTOP_SETUP_KEY);
}

export function isDesktopPaywallPending(): boolean {
  return readFlag(DESKTOP_PAYWALL_PENDING_KEY);
}

export function markDesktopPaywallPending(): void {
  writeFlag(DESKTOP_PAYWALL_PENDING_KEY);
}

export function clearDesktopPaywallPending(): void {
  removeFlag(DESKTOP_PAYWALL_PENDING_KEY);
}

export function hasSentFirstDesktopMessage(): boolean {
  try {
    return !!window.localStorage.getItem(FIRST_DESKTOP_MESSAGE_KEY);
  } catch {
    // Unreadable storage: "not sent", so the offer never shows on a guess.
    return false;
  }
}

/** Armed at setup, and a message has been sent from this install. Local reads only. */
export function isDeferredPaywallDue(): boolean {
  return isDesktopPaywallPending() && hasSentFirstDesktopMessage();
}
