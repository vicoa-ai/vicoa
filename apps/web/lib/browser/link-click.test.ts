import { describe, expect, it } from 'vitest';
import { opensInTab } from './link-click';

const click = (over: Partial<MouseEvent> = {}) => ({
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...over,
});
const LOCAL = 'http://localhost:3000/a';
const SITE = 'https://example.com/docs';

describe('opensInTab', () => {
  it("takes a local server's page, and leaves any other to the system's browser", () => {
    expect(opensInTab(click(), LOCAL, 'system', true)).toBe(true);
    expect(opensInTab(click(), SITE, 'system', true)).toBe(false);
  });

  it('swaps the two with ⌘ on a Mac and Ctrl elsewhere', () => {
    expect(opensInTab(click({ metaKey: true }), SITE, 'system', true)).toBe(true);
    expect(opensInTab(click({ metaKey: true }), LOCAL, 'system', true)).toBe(false);
    expect(opensInTab(click({ ctrlKey: true }), SITE, 'system', false)).toBe(true);
    expect(opensInTab(click({ ctrlKey: true }), LOCAL, 'system', false)).toBe(false);
  });

  it('takes every web page where the user chose so, and ⌘ still swaps', () => {
    expect(opensInTab(click(), SITE, 'vicoa', true)).toBe(true);
    expect(opensInTab(click(), LOCAL, 'vicoa', true)).toBe(true);
    expect(opensInTab(click({ metaKey: true }), SITE, 'vicoa', true)).toBe(false);
    expect(opensInTab(click({ metaKey: true }), LOCAL, 'vicoa', true)).toBe(false);
    expect(opensInTab(click(), 'mailto:a@example.com', 'vicoa', true)).toBe(false);
  });

  it('leaves other clicks and other kinds of link alone', () => {
    expect(opensInTab(click({ ctrlKey: true }), LOCAL, 'system', true)).toBe(false);
    expect(opensInTab(click({ metaKey: true }), SITE, 'system', false)).toBe(false);
    expect(opensInTab(click({ metaKey: true, shiftKey: true }), SITE, 'system', true)).toBe(false);
    expect(opensInTab(click({ button: 1 }), LOCAL, 'system', true)).toBe(false);
    expect(opensInTab(click({ metaKey: true }), 'mailto:a@example.com', 'system', true)).toBe(false);
  });
});
