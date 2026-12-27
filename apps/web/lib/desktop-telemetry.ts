/**
 * The desktop onboarding event vocabulary — the single owner of every event
 * name, payload shape, and identity call the desktop funnel emits.
 *
 * **Why a module and not inline `posthog.capture('some_string', {...})`:** the
 * rest of the web app has ~28 scattered capture sites with no shared
 * definition, and the consequences are on the record — the canonical event list
 * had to be reverse-engineered from source into
 * `.claude/skills/posthog-analytics/SKILL.md`, and `source` silently acquired
 * two meanings (surface vs. trigger reason). The desktop events reproduced the
 * pattern immediately: 14 raw strings that drifted from their own design doc
 * inside a day. Names and payloads are string-literal-union typed here, so a
 * typo is a build error rather than an event that quietly goes nowhere.
 *
 * **Governing constraint: no telemetry failure may block onboarding.** Captures
 * are fire-and-forget (`posthog-js` does not throw from `capture`, and no-ops
 * entirely on a missing token); `identify`/`reset` are wrapped, matching the
 * localStorage discipline in `desktop-auth.ts` and `desktop-onboarding.ts`.
 *
 * Naming is deliberately split:
 *  - `desktop_onboarding_*` for step events, which have no web/mobile analogue
 *    (mobile onboards through survey/news/personalizing; desktop scans a
 *    machine for agents). Splitting also sidesteps the three-way `onboarding_*`
 *    conflation the posthog-analytics skill already warns about.
 *  - **existing shared names** for cross-surface business events (paywall,
 *    checkout, activation), which are only worth anything if they compare
 *    across surfaces. Each adopts whichever name already exists — `paywall_*`
 *    from mobile, `checkout_*` from web — so the event spans the two surfaces
 *    that can meaningfully be compared.
 */

import posthog from 'posthog-js';
import type { BillingInterval } from '@/lib/backend-api';
import type { ScanStuckReason, ScannedAgent } from '@/lib/desktop-agent-scan';
import type { DaemonFailure } from '@/lib/desktop-daemon';

/**
 * Which app this bundle is.
 *
 * Compile-time, matching the `posthog-identify.tsx` / `desktop-auth-gate.tsx`
 * precedent: `build-renderer.mjs` bakes `NEXT_PUBLIC_VICOA_DESKTOP=1` into the
 * desktop renderer bundle, so this folds to a constant per build.
 *
 * Known limitation: the **dev shell** (`next dev` on :3000) has no such flag
 * and therefore tags `source: 'web'` — dogfooding lands in the web funnel. A
 * runtime `getDesktopConfig()` read would fix it, but this value is consumed by
 * `instrumentation-client.ts` at client init, before the preload global is a
 * safe read. One developer against ~2,000 web landers/month; accepted, not
 * fixed.
 */
export const SURFACE: 'desktop' | 'web' =
  process.env.NEXT_PUBLIC_VICOA_DESKTOP === '1' ? 'desktop' : 'web';

/** Agent ids installed on this machine, plus their count. */
export interface ScanPayload {
  installed: string[];
  installed_count: number;
}

export type ImportHiddenReason = 'no_agent' | 'unsupported' | 'nothing_found' | 'failed' | 'slow';
/** Where the user started an import of past sessions. */
export type SessionImportEntry = 'onboarding' | 'project_menu' | 'machines' | 'history';
export type MachineLimitSurface = 'setup' | 'dialog';

/**
 * The event catalog: name → payload shape.
 *
 * Every desktop event in the product is on this list. If it isn't here, it
 * cannot be captured through this module — which is the point.
 */
type EventMap = {
  // ── App lifecycle ─────────────────────────────────────────────────────────
  /**
   * The desktop app was launched. Fires once per renderer load (≈ once per app
   * open) from `DesktopAuthGate`, BEFORE any onboarding/auth branch — so unlike
   * `desktop_onboarding_intro_started` (which fires only on the first-run intro)
   * it also captures **returning** users reopening an already-onboarded app.
   * This is the open signal the download→open→activate funnel needs; without it
   * "did they open the app after installing?" is unanswerable for anyone who
   * skips or has already seen onboarding.
   *
   * `first_run` is true on a machine that has never seen the intro. Mac-vs-
   * Windows split comes free from the autocaptured `$os`; `app_version` is
   * carried here because Electron's app version is not in the user agent, so
   * posthog-js cannot autocapture it (`$app_version` is a mobile-SDK property).
   * Every other event gets it from the super property (`registerAppVersion`);
   * the explicit payload stays so queries written against this event keep
   * working.
   */
  desktop_app_opened: { first_run: boolean; app_version: string | null };

  // ── Step funnel ───────────────────────────────────────────────────────────
  desktop_onboarding_intro_started: Record<string, never>;
  desktop_onboarding_intro_step_viewed: { step_index: number; step_id: string };
  desktop_onboarding_intro_completed: { skipped: boolean; steps_completed: number };
  desktop_onboarding_signin_started: { method: 'browser_handoff' };
  /**
   * The waiting screen mounted — i.e. the browser handoff got as far as "we are
   * now waiting for the deep link". Without it, `signin_started` with no
   * `signin_returned` is a single undifferentiated hole (29 people in the first
   * seven weeks): it cannot distinguish "the browser never opened" from "the
   * browser opened and they gave up". This event splits that hole in two.
   */
  desktop_onboarding_signin_waiting: Record<string, never>;
  /** "Browser didn't open? Try again" / "Try again" pressed. */
  desktop_onboarding_signin_retried: { after_error: boolean };
  /** "Cancel sign-in" pressed — an explicit abandon, as opposed to vanishing. */
  desktop_onboarding_signin_cancelled: Record<string, never>;
  desktop_onboarding_signin_returned: { outcome: SignInOutcome };
  desktop_onboarding_look_viewed: Record<string, never>;
  desktop_onboarding_look_chosen: { theme: string };
  desktop_onboarding_scan_viewed: Record<string, never>;
  desktop_onboarding_scan_completed: ScanPayload & {
    phase: 'found' | 'empty' | 'stuck';
    reason?: ScanStuckReason;
  };
  desktop_onboarding_scan_rescanned: { installed_count: number };
  desktop_onboarding_scan_continued: { skipped: boolean };
  /** How much the past-sessions step offered. */
  desktop_onboarding_import_viewed: { project_count: number; session_count: number };
  /** The step was left out. `slow`: the list wasn't ready soon after Continue. */
  desktop_onboarding_import_hidden: { reason: ImportHiddenReason };
  desktop_onboarding_import_continued: {
    skipped: boolean;
    project_count: number;
    session_count: number;
  };
  /** Fires once per `entry` when the import queue runs empty. */
  sessions_imported: { entry: SessionImportEntry; imported: number; failed: number };
  /** The daemon did not answer in 30s and the app is starting it a second time. */
  desktop_daemon_start_slow: Record<string, never>;
  desktop_daemon_start_failed: { failure: DaemonFailure | 'unknown' };
  /** Install pressed, in onboarding or on the new-session screen: `$current_url` tells them apart. */
  agent_install_started: { agent: string };
  /** `error_code` is a stable code, the daemon's or one from `agent-install-rpc.ts`, never a message. */
  agent_install_finished: {
    agent: string;
    outcome: 'installed' | 'failed';
    error_code?: string;
  };
  desktop_onboarding_completed: { installed_count: number };

  // ── The plan has no room for this computer. The upgrade path in between is
  //    `upgrade_page_viewed` → `checkout_started` → `checkout_completed`, by `entry`.
  machine_limit_shown: { surface: MachineLimitSurface };
  machine_limit_machine_removed: { surface: MachineLimitSurface };
  /** It connected after all: a machine was removed, or the plan was upgraded. */
  machine_limit_cleared: { surface: MachineLimitSurface };

  // ── Shared business events (existing names, split by the `source` super
  //    property rather than by a name prefix) ────────────────────────────────
  paywall_opened: Record<string, never>;
  paywall_declined: { interval: BillingInterval };
  pricing_cta_clicked: { plan: 'pro'; interval: BillingInterval };
  checkout_started: { plan: 'pro'; interval: BillingInterval };
  checkout_failed: { plan: 'pro'; interval: BillingInterval; status: number | null };
  first_web_message_sent: Record<string, never>;
  first_desktop_message_sent: Record<string, never>;

  // ── The new-session screen (the stretch between onboarding and activation) ─
  //
  // Half of everyone who finishes desktop onboarding never creates a session,
  // and until these events there was NOTHING emitted between
  // `desktop_onboarding_completed` and `session_created` — the largest leak in
  // the product had no diagnostic surface at all. Unprefixed on purpose: the
  // screen and its failure modes are identical on web, so `source` splits them
  // (same doctrine as `session_created` / `checkout_started`).
  /**
   * The new-session screen resolved its machine list. Fires once per mount,
   * AFTER the first `listMachines` settles — a mount-time capture would report
   * `none` for everyone, since the list is always empty on the first render.
   */
  new_session_viewed: { machine_state: MachineState; machine_count: number };
  /**
   * The user pressed send and nothing happened. `handleSubmit` returns early
   * when there is no machine / no directory / no prompt, with no toast and no
   * disabled-state explanation — which is exactly what a rageclick looks like
   * from the inside (17 desktop users rage-clicked this screen's dead zone in
   * the first seven weeks). Fires at most once per reason per mount, so a
   * five-click burst is one event, not five.
   */
  session_submit_blocked: { reason: SubmitBlockedReason; machine_state: MachineState };
  /**
   * Session creation was attempted and failed. `reason` is a stable code, never
   * the user-facing copy, so the shape survives message rewording. A
   * `spawn_error` also carries the daemon's own `cause` (see
   * `SpawnFailureDetail`; absent when the daemon is too old to send one) and
   * the agent that was asked for.
   */
  session_create_failed: { reason: SessionCreateFailure } & SessionCreateFailedDetail;

  // ── Desktop-only ──────────────────────────────────────────────────────────
  /**
   * An already-entitled user (typically an iOS/Android subscriber — the backend
   * keeps one subscription row per user with a `provider` column) was correctly
   * NOT re-prompted. No other surface has this concept, so it keeps its
   * desktop-specific name.
   */
  desktop_paywall_skipped_entitled: { provider: string | null };
};

type EventName = keyof EventMap;

/** Sole capture seam. Typed so an unknown name or a wrong payload won't build. */
function capture<E extends EventName>(
  event: E,
  ...[payload]: EventMap[E] extends Record<string, never> ? [] : [EventMap[E]]
): void {
  posthog.capture(event, payload);
}

// ── Super properties ──────────────────────────────────────────────────────

/** The running desktop build's version, once the updates bridge has answered. */
let appVersion: string | null = null;

/**
 * Stamp every event from this bundle with its surface and, on desktop, the app
 * version once known. Runs at client init (`instrumentation-client.ts`) and
 * again after `posthog.reset()`, which wipes super properties along with the
 * identity.
 */
export function registerSuperProperties(): void {
  try {
    posthog.register(
      appVersion ? { source: SURFACE, app_version: appVersion } : { source: SURFACE },
    );
  } catch {
    // Never let an analytics failure surface in the caller's path.
  }
}

/**
 * Tag every subsequent event with the desktop app version, so any funnel can be
 * split release-over-release by filtering on `app_version` rather than joining
 * back to `desktop_app_opened`.
 *
 * The version arrives over async IPC, so an event that beats it (in practice
 * the autocaptured first pageview) carries the value persisted by the previous
 * launch: the old version, on the first launch after an update.
 */
export function registerAppVersion(version: string): void {
  appVersion = version;
  registerSuperProperties();
}

// ── App lifecycle ─────────────────────────────────────────────────────────

/**
 * Once-per-load guard. `DesktopAuthGate` can mount more than once (StrictMode's
 * double-invoke in dev; a nested gate), and a single launch must be one open.
 */
let appOpenedFired = false;

/**
 * The desktop app was opened. Fire-and-forget from `DesktopAuthGate`'s mount,
 * on every launch regardless of auth/onboarding state.
 */
export function trackAppOpened(payload: { first_run: boolean; app_version: string | null }): void {
  if (appOpenedFired) return;
  appOpenedFired = true;
  capture('desktop_app_opened', payload);
}

// ── Intro (pre-auth) ────────────────────────────────────────────────────────

export function trackIntroStarted(): void {
  capture('desktop_onboarding_intro_started');
}

export function trackIntroStepViewed(stepIndex: number, stepId: string): void {
  capture('desktop_onboarding_intro_step_viewed', { step_index: stepIndex, step_id: stepId });
}

export function trackIntroCompleted(skipped: boolean, stepsCompleted: number): void {
  capture('desktop_onboarding_intro_completed', { skipped, steps_completed: stepsCompleted });
}

// ── Sign-in handoff ─────────────────────────────────────────────────────────

export type SignInOutcome = 'success' | 'mismatch' | 'error';

export function trackSignInWaiting(): void {
  capture('desktop_onboarding_signin_waiting');
}

export function trackSignInRetried(afterError: boolean): void {
  capture('desktop_onboarding_signin_retried', { after_error: afterError });
}

export function trackSignInCancelled(): void {
  capture('desktop_onboarding_signin_cancelled');
}

export function trackSignInStarted(): void {
  // `method` is a constant today, but the browser handoff is not the only
  // conceivable desktop sign-in (an in-window flow has been floated), and a
  // one-valued property is far cheaper now than a rename later.
  capture('desktop_onboarding_signin_started', { method: 'browser_handoff' });
}

export function trackSignInReturned(outcome: SignInOutcome): void {
  capture('desktop_onboarding_signin_returned', { outcome });
}

// ── Daemon start ────────────────────────────────────────────────────────────

export function trackDaemonStartSlow(): void {
  capture('desktop_daemon_start_slow');
}

export function trackDaemonStartFailed(failure: DaemonFailure | null): void {
  capture('desktop_daemon_start_failed', { failure: failure ?? 'unknown' });
}

// ── Color scheme ────────────────────────────────────────────────────────────

export function trackLookViewed(): void {
  capture('desktop_onboarding_look_viewed');
}

export function trackLookChosen(theme: string): void {
  capture('desktop_onboarding_look_chosen', { theme });
}

// ── Agent scan ──────────────────────────────────────────────────────────────

/**
 * Which agents are installed, and how many.
 *
 * Bounded to the agents Vicoa's own catalog knows about — this is emphatically
 * not a machine inventory. It answers the two questions the scan step exists to
 * answer: what share of installs can never activate (`installed_count === 0`),
 * and which agent to prioritise.
 *
 * Anything other than a real array reads as "we don't know" → zero, rather than
 * throwing: this is called from the scan's render path, and a malformed
 * `available_agents` on a machine row must degrade the telemetry, not the
 * onboarding step.
 */
export function scanPayload(agents: readonly ScannedAgent[] | null | undefined): ScanPayload {
  if (!Array.isArray(agents)) return { installed: [], installed_count: 0 };
  const installed = agents
    .filter((agent) => agent?.installed === true && typeof agent.id === 'string')
    .map((agent) => agent.id);
  return { installed, installed_count: installed.length };
}

export function trackScanViewed(): void {
  capture('desktop_onboarding_scan_viewed');
}

/**
 * The scan settled.
 *
 * `phase: 'empty'` means the machine had not appeared after the empty-timeout —
 * the user is watching "Starting up…". It is NOT terminal: the poll keeps
 * running, so a slow daemon emits `empty` and then `found`. Treat `found` as
 * the authoritative outcome for a person and `empty` as "waited through the
 * timeout"; querying the LAST `desktop_onboarding_scan_completed` per person
 * gives the right answer either way.
 *
 * `phase: 'stuck'` is the step giving up on waiting and saying why, with
 * `reason` naming it (`not_started`, `not_connected`, `machine_limit`,
 * `auth_failed`, `not_desktop`). Also not terminal: the poll goes on, so a
 * daemon that comes up late still ends in `found`.
 */
export function trackScanCompleted(
  agents: readonly ScannedAgent[] | null | undefined,
  phase: 'found' | 'empty' | 'stuck',
  reason?: ScanStuckReason,
): void {
  capture('desktop_onboarding_scan_completed', {
    ...scanPayload(agents),
    phase,
    ...(reason ? { reason } : {}),
  });
}

/**
 * Rescan pressed. `installed_count` is the count **at press time** — i.e. the
 * state the user was looking at when they decided to press, which is the thing
 * that explains the press ("I had none, I installed one, let me re-check").
 * Whether it worked is answered by the `installed_count` on the subsequent
 * `desktop_onboarding_completed`.
 */
export function trackScanRescanned(installedCount: number): void {
  capture('desktop_onboarding_scan_rescanned', { installed_count: installedCount });
}

export function trackScanContinued(skipped: boolean): void {
  capture('desktop_onboarding_scan_continued', { skipped });
}

// ── Machine limit ───────────────────────────────────────────────────────────

export function trackMachineLimitShown(surface: MachineLimitSurface): void {
  capture('machine_limit_shown', { surface });
}

export function trackMachineLimitMachineRemoved(surface: MachineLimitSurface): void {
  capture('machine_limit_machine_removed', { surface });
}

export function trackMachineLimitCleared(surface: MachineLimitSurface): void {
  capture('machine_limit_cleared', { surface });
}

// ── Past sessions ───────────────────────────────────────────────────────────

export function trackImportViewed(projectCount: number, sessionCount: number): void {
  capture('desktop_onboarding_import_viewed', {
    project_count: projectCount,
    session_count: sessionCount,
  });
}

export function trackImportHidden(reason: ImportHiddenReason): void {
  capture('desktop_onboarding_import_hidden', { reason });
}

export function trackImportContinued(pickedProjects: number, pickedSessions: number): void {
  capture('desktop_onboarding_import_continued', {
    skipped: pickedSessions === 0,
    project_count: pickedProjects,
    session_count: pickedSessions,
  });
}

export function trackSessionsImported(
  entry: SessionImportEntry,
  imported: number,
  failed: number,
): void {
  capture('sessions_imported', { entry, imported, failed });
}

export function trackAgentInstallStarted(agent: string): void {
  capture('agent_install_started', { agent });
}

export function trackAgentInstallFinished(
  agent: string,
  outcome: 'installed' | 'failed',
  errorCode?: string | null,
): void {
  capture('agent_install_finished', {
    agent,
    outcome,
    ...(errorCode ? { error_code: errorCode } : {}),
  });
}

// ── Paywall + checkout ──────────────────────────────────────────────────────

export function trackPaywallOpened(): void {
  capture('paywall_opened');
}

export function trackPaywallDeclined(interval: BillingInterval): void {
  capture('paywall_declined', { interval });
}

export function trackPaywallSkippedEntitled(provider: string | null): void {
  capture('desktop_paywall_skipped_entitled', { provider });
}

export function trackPricingCtaClicked(interval: BillingInterval): void {
  // `plan` matches web's payload (`pricing-cards.tsx`), so the merged event has
  // one shape across both surfaces. Desktop's paywall only sells Pro.
  capture('pricing_cta_clicked', { plan: 'pro', interval });
}

export function trackCheckoutStarted(interval: BillingInterval): void {
  capture('checkout_started', { plan: 'pro', interval });
}

/**
 * Checkout could not be started — an API failure, not a user decision.
 *
 * Deliberately NOT web's `checkout_abandoned`, which means the user closed the
 * Stripe tab. Conflating the two would make a backend outage read as cold feet.
 */
export function trackCheckoutFailed(interval: BillingInterval, status: number | null): void {
  capture('checkout_failed', { plan: 'pro', interval, status });
}

// ── New-session screen ──────────────────────────────────────────────────────

/**
 * What the machine picker resolved to.
 *
 * `none` — the account has no machine at all. On desktop this is the damning
 * one: the daemon is bundled and supervised by Electron, so a desktop user in
 * this state is looking at copy that tells them to run `vicoa daemon`, a
 * command they do not have and should never need.
 * `offline` — machines exist but none is connected.
 * `online` — at least one machine is reachable.
 */
export type MachineState = 'none' | 'offline' | 'online';

/**
 * Why the composer cannot submit. Ordered by precedence: the first one that
 * applies is the one the user is shown and the one that is captured, so a
 * machine that is both absent and offline reports the actionable reason.
 */
export type SubmitBlockedReason =
  | 'no_api'
  | 'no_machine'
  | 'machine_offline'
  | 'no_directory'
  | 'agent_not_installed';

/** Stable failure codes for session creation — never the user-facing string. */
export type SessionCreateFailure =
  | 'spawn_error'
  | 'machine_offline'
  | 'daemon_timeout'
  | 'daemon_disconnected'
  | 'unknown';

/**
 * Once-per-mount guards. The point of these events is "did this person hit this
 * wall", not "how many times did they click it" — and a rageclick is by
 * definition a burst, so an ungated capture would report the loudest user
 * rather than the widest problem.
 */
let newSessionViewFired = false;
const submitBlockedFired = new Set<SubmitBlockedReason>();

/** Call from the new-session screen's unmount so a revisit re-arms the guards. */
export function resetNewSessionGuards(): void {
  newSessionViewFired = false;
  submitBlockedFired.clear();
}

export function trackNewSessionViewed(state: MachineState, machineCount: number): void {
  if (newSessionViewFired) return;
  newSessionViewFired = true;
  capture('new_session_viewed', { machine_state: state, machine_count: machineCount });
}

export function trackSubmitBlocked(reason: SubmitBlockedReason, state: MachineState): void {
  if (submitBlockedFired.has(reason)) return;
  submitBlockedFired.add(reason);
  capture('session_submit_blocked', { reason, machine_state: state });
}

/**
 * Why the daemon could not start a session, as `spawn-session` reports it.
 *
 * `cause` is the daemon's stable code (`not_installed`, `launch_failed`,
 * `exited_early`, `registration_timeout`, …; the list lives with
 * `SpawnFailure` in the daemon). `exit_code` is the exit status of a session
 * that died before it registered, `os_error` the OS error number of a launch
 * that failed. None of them is the message, which can carry paths.
 */
export interface SpawnFailureDetail {
  cause: string;
  exit_code?: number;
  os_error?: number;
}

export type SessionCreateFailedDetail = Partial<SpawnFailureDetail> & { agent_type?: string };

/** What a code may look like. Anything else is dropped, so free text never reaches telemetry. */
const SPAWN_FAILURE_CODE = /^[a-z_]{1,40}$/;

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * The failure detail of a `spawn-session` result, or null when it carries none
 * (a daemon too old to classify its failures).
 */
export function readSpawnFailure(result: Record<string, unknown>): SpawnFailureDetail | null {
  const code = result.error_code;
  if (typeof code !== 'string' || !SPAWN_FAILURE_CODE.test(code)) return null;
  const detail: SpawnFailureDetail = { cause: code };
  const exitCode = finiteNumber(result.exit_code);
  if (exitCode !== undefined) detail.exit_code = exitCode;
  const osError = finiteNumber(result.os_error);
  if (osError !== undefined) detail.os_error = osError;
  return detail;
}

export function trackSessionCreateFailed(
  reason: SessionCreateFailure,
  detail: SessionCreateFailedDetail = {},
): void {
  capture('session_create_failed', { reason, ...detail });
}

// ── Onboarding complete ─────────────────────────────────────────────────────

export function trackOnboardingCompleted(installedCount: number): void {
  capture('desktop_onboarding_completed', {
    installed_count: installedCount,
  });
}

// ── Activation ──────────────────────────────────────────────────────────────

/**
 * In-memory backstop for the localStorage guard below. Only load-bearing when
 * storage throws (private mode, disabled storage, quota): it holds the event to
 * once per page load instead of once per message.
 */
let firstMessageFired = false;

/**
 * Canonical activation, surface-aware: `first_web_message_sent` on web,
 * `first_desktop_message_sent` on desktop.
 *
 * Owns its own once-per-install guard, keyed per surface. The web key is
 * byte-identical to the one the inline code used (`vicoa:first_web_message_sent`),
 * so existing web installs stay marked and don't re-fire.
 *
 * The guard used to sit inline in the chat page's send `try` block, where a
 * localStorage throw was caught by the *send*'s error handler — rolling back the
 * optimistic message and alerting "Failed to send message" for a message that
 * had in fact been delivered. Telemetry must never be able to do that.
 */
export function trackFirstMessageSent(): void {
  if (firstMessageFired) return;
  const event = SURFACE === 'desktop' ? 'first_desktop_message_sent' : 'first_web_message_sent';
  try {
    const key = `vicoa:${event}`;
    if (window.localStorage.getItem(key)) {
      firstMessageFired = true;
      return;
    }
    window.localStorage.setItem(key, '1');
  } catch {
    // Unreadable storage: fall through and fire. The in-memory guard caps this
    // at one per page load — over-counting a rare cohort slightly beats losing
    // activation for them entirely.
  }
  firstMessageFired = true;
  capture(event);
}

// ── Identity ────────────────────────────────────────────────────────────────

/** Last id handed to `identify`, so a token refresh doesn't re-emit `$set`. */
let lastIdentifiedId: string | null = null;

/**
 * Attach desktop events to the Supabase user.
 *
 * Pre-auth intro events fire against an anonymous id; `identify()` merges them
 * into the person. The browser sign-in leg is a *separate* anonymous id that
 * identifies to the same Supabase UUID, so PostHog merges that too and the
 * funnel joins with no extra work.
 */
export function identifyDesktopUser(userId: string, email?: string | null): void {
  if (lastIdentifiedId === userId) return;
  try {
    posthog.identify(userId, email ? { email } : undefined);
    lastIdentifiedId = userId;
  } catch {
    // Never let an analytics failure surface in an auth path.
  }
}

/**
 * Drop the identified person on sign-out.
 *
 * This matters more on desktop than anywhere else: a Mac is shared physical
 * hardware, so without a reset user B inherits user A's PostHog person and
 * every subsequent event is attributed to the wrong human.
 */
export function resetIdentity(): void {
  try {
    posthog.reset();
    lastIdentifiedId = null;
  } catch {
    // As above.
  }
  // reset() also clears super properties. Without re-applying them, the next
  // person to sign in on this machine emits events with no `source` or
  // `app_version` until the app is relaunched, and drops out of the desktop
  // funnel entirely.
  registerSuperProperties();
}
