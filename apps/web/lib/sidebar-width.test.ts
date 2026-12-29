import { describe, expect, test } from 'vitest';

import { DESKTOP_SIDEBAR, parseSidebarWidth, WEB_SIDEBAR } from './sidebar-width';

describe('parseSidebarWidth', () => {
  test('a saved width is used as it is', () => {
    expect(parseSidebarWidth('320', WEB_SIDEBAR)).toBe(320);
  });

  test('nothing saved, or nothing readable, is the default', () => {
    expect(parseSidebarWidth(null, WEB_SIDEBAR)).toBe(256);
    expect(parseSidebarWidth('', DESKTOP_SIDEBAR)).toBe(256);
    expect(parseSidebarWidth('wide', DESKTOP_SIDEBAR)).toBe(256);
  });

  test('a width out of bounds is brought back inside them', () => {
    expect(parseSidebarWidth('90', WEB_SIDEBAR)).toBe(180);
    expect(parseSidebarWidth('90', DESKTOP_SIDEBAR)).toBe(200);
    expect(parseSidebarWidth('900', WEB_SIDEBAR)).toBe(600);
    expect(parseSidebarWidth('900', DESKTOP_SIDEBAR)).toBe(480);
  });
});
