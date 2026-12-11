import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DESKTOP_INTRO_KEY,
  DESKTOP_PAYWALL_PENDING_KEY,
  DESKTOP_SETUP_KEY,
  FIRST_DESKTOP_MESSAGE_KEY,
  clearDesktopPaywallPending,
  hasCompletedDesktopSetup,
  hasSeenDesktopIntro,
  isDeferredPaywallDue,
  markDesktopIntroSeen,
  markDesktopPaywallPending,
  markDesktopSetupDone,
} from './desktop-onboarding';

function stubStorage(impl: Partial<Storage>) {
  vi.stubGlobal('window', { localStorage: impl });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('desktop onboarding flags', () => {
  it('round-trips the intro flag', () => {
    const store: Record<string, string> = {};
    stubStorage({
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => {
        store[k] = v;
      },
    });

    expect(hasSeenDesktopIntro()).toBe(false);
    markDesktopIntroSeen();
    expect(hasSeenDesktopIntro()).toBe(true);
    expect(store[DESKTOP_INTRO_KEY]).toBe('true');
  });

  it('round-trips the setup flag', () => {
    const store: Record<string, string> = {};
    stubStorage({
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => {
        store[k] = v;
      },
    });

    expect(hasCompletedDesktopSetup()).toBe(false);
    markDesktopSetupDone();
    expect(hasCompletedDesktopSetup()).toBe(true);
    expect(store[DESKTOP_SETUP_KEY]).toBe('true');
  });

  it('keeps the two flags independent', () => {
    const store: Record<string, string> = {};
    stubStorage({
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => {
        store[k] = v;
      },
    });

    markDesktopIntroSeen();
    expect(hasSeenDesktopIntro()).toBe(true);
    expect(hasCompletedDesktopSetup()).toBe(false);
  });

  it('reads false when localStorage throws', () => {
    // Private mode / disabled storage. Re-showing the intro is a mild
    // annoyance; throwing here would strand the gate mid-decision.
    stubStorage({
      getItem: () => {
        throw new Error('storage disabled');
      },
      setItem: () => {
        throw new Error('storage disabled');
      },
    });

    expect(hasSeenDesktopIntro()).toBe(false);
    expect(hasCompletedDesktopSetup()).toBe(false);
  });

  it('does not throw when a write fails', () => {
    stubStorage({
      getItem: () => null,
      setItem: () => {
        throw new Error('quota exceeded');
      },
    });

    expect(() => markDesktopIntroSeen()).not.toThrow();
    expect(() => markDesktopSetupDone()).not.toThrow();
  });

  it('treats any non-"true" value as not done', () => {
    stubStorage({ getItem: () => 'yes', setItem: () => {} });
    expect(hasSeenDesktopIntro()).toBe(false);
  });

  describe('the deferred paywall', () => {
    function memoryStorage(): Record<string, string> {
      const store: Record<string, string> = {};
      stubStorage({
        getItem: (k: string) => store[k] ?? null,
        setItem: (k: string, v: string) => {
          store[k] = v;
        },
        removeItem: (k: string) => {
          delete store[k];
        },
      });
      return store;
    }

    it('is not due on an install that was never armed, message or not', () => {
      // Installs that finished setup before the offer moved here.
      const store = memoryStorage();
      store[FIRST_DESKTOP_MESSAGE_KEY] = '1';
      expect(isDeferredPaywallDue()).toBe(false);
    });

    it('is not due while armed but no message has been sent', () => {
      memoryStorage();
      markDesktopPaywallPending();
      expect(isDeferredPaywallDue()).toBe(false);
    });

    it('is due once armed and a message has been sent', () => {
      const store = memoryStorage();
      markDesktopPaywallPending();
      store[FIRST_DESKTOP_MESSAGE_KEY] = '1';
      expect(store[DESKTOP_PAYWALL_PENDING_KEY]).toBe('true');
      expect(isDeferredPaywallDue()).toBe(true);
    });

    it('stops being due once cleared', () => {
      const store = memoryStorage();
      markDesktopPaywallPending();
      store[FIRST_DESKTOP_MESSAGE_KEY] = '1';
      clearDesktopPaywallPending();
      expect(store[DESKTOP_PAYWALL_PENDING_KEY]).toBeUndefined();
      expect(isDeferredPaywallDue()).toBe(false);
    });

    it('is never due when storage cannot be read, so it never shows on a guess', () => {
      stubStorage({
        getItem: () => {
          throw new Error('storage disabled');
        },
        setItem: () => {},
        removeItem: () => {},
      });
      expect(isDeferredPaywallDue()).toBe(false);
    });

    it('does not throw when clearing fails', () => {
      stubStorage({
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {
          throw new Error('storage disabled');
        },
      });
      expect(() => clearDesktopPaywallPending()).not.toThrow();
    });
  });
});
