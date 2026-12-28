import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('posthog-js', () => ({ default: { capture: vi.fn(), identify: vi.fn(), reset: vi.fn(), register: vi.fn() } }));
vi.mock('@/lib/agent-instance-api', () => ({ postInstanceMessage: vi.fn() }));
vi.mock('@/lib/attachment-upload', () => ({ uploadAttachment: vi.fn() }));
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }));
const listeners = vi.hoisted(() => new Set<(payload: unknown) => void>());
vi.mock('@/lib/ws-client', () => ({
  getWsClient: () => ({
    subscribe: (listener: (payload: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  }),
}));

import type { NewSessionStart } from '@/lib/new-session-start';

let store: Record<string, string>;

/** Fresh modules on the desktop surface: SURFACE is read once, at import. */
async function loadDesktop() {
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_VICOA_DESKTOP', '1');
  const [{ startNewSession }, onboarding] = await Promise.all([
    import('@/lib/new-session-start'),
    import('@/lib/desktop-onboarding'),
  ]);
  return { startNewSession, onboarding };
}

function promptStart(): NewSessionStart<Record<string, unknown>> {
  return {
    spawn: async () => ({ agent_instance_id: 'i1' }),
    started: () => 'i1',
    registered: async () => {},
    prompt: 'Fix the login page',
    images: [],
  };
}

function promptStored() {
  const body = { t: 'new-message', id: 'm1', instance_id: 'i1', sender_type: 'USER' };
  for (const listener of [...listeners]) listener({ entity: 'messages', entity_id: 'm1', event_id: 'e1', body });
}

beforeEach(() => {
  store = {};
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => {
        store[k] = v;
      },
      removeItem: (k: string) => {
        delete store[k];
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the plan offer setup arms, after a New Session start', () => {
  it('is due once a prompt went out from New Session', async () => {
    const { startNewSession, onboarding } = await loadDesktop();
    onboarding.markDesktopPaywallPending();
    expect(onboarding.isDeferredPaywallDue()).toBe(false);

    await startNewSession(promptStart());
    expect(onboarding.isDeferredPaywallDue()).toBe(false);
    promptStored();

    expect(store[onboarding.FIRST_DESKTOP_MESSAGE_KEY]).toBe('1');
    expect(onboarding.isDeferredPaywallDue()).toBe(true);
  });

  it('stays off for an install setup never armed', async () => {
    const { startNewSession, onboarding } = await loadDesktop();

    await startNewSession(promptStart());
    promptStored();

    expect(store[onboarding.FIRST_DESKTOP_MESSAGE_KEY]).toBe('1');
    expect(onboarding.isDeferredPaywallDue()).toBe(false);
  });
});
