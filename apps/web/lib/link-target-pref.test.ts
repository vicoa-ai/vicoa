import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { linkTarget, setLinkTarget } from './link-target-pref';

const stored = new Map<string, string>();
const dispatchEvent = vi.fn();

beforeEach(() => {
  stored.clear();
  dispatchEvent.mockClear();
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    },
    dispatchEvent,
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('where links open', () => {
  it("is the system's browser unless Vicoa was chosen", () => {
    expect(linkTarget()).toBe('system');
    setLinkTarget('vicoa');
    expect(linkTarget()).toBe('vicoa');
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
  });

  it('stores nothing for the default', () => {
    setLinkTarget('vicoa');
    setLinkTarget('system');
    expect(stored.size).toBe(0);
    expect(linkTarget()).toBe('system');
  });
});
