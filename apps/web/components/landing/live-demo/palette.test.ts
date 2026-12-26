import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const site = css('styles/site.css');
const app = css('app/globals.css');

const colours = (sheet: string, from: string, variable: RegExp) => {
  const start = sheet.indexOf(from);
  return Object.fromEntries([...sheet.slice(start, sheet.indexOf('}', start)).matchAll(variable)].map(([, name, value]) => [name, value]));
};

describe("the demo's palette", () => {
  it.each([
    ['light', '\n.site-app {', '--background:'],
    ['dark', '\n.dark .site-app {', '\n  .dark {'],
  ])("is the app's in the %s theme", (_, demo, theme) => {
    const drawn = colours(site, demo, /--color-([\w-]+): hsl\(([^)]+)\)/g);
    expect(Object.keys(drawn)).toHaveLength(8);
    expect(colours(app, theme, /--([\w-]+): ([\d.]+ [\d.]+% [\d.]+%)/g)).toMatchObject(drawn);
  });
});
