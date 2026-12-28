import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';

import type { SidebarLineProvider } from '@/lib/global-usage';
import { SidebarUsagePreview } from './sidebar-usage';

const LINE: SidebarLineProvider[] = [
  { provider: 'claude', windows: [{ key: 'claude:five_hour', label: 'Session', short: '5h', usedPct: 64 }] },
];
const NOTHING_TICKED = 'Nothing ticked to show';

function render(line: SidebarLineProvider[], waiting = false, chosen: string[] | null = null): string {
  return renderToStaticMarkup(
    <SidebarUsagePreview line={line} chosen={chosen} percentMode="left" waiting={waiting} />,
  );
}

describe('SidebarUsagePreview', () => {
  test('is a picture of the line, with nothing to click', () => {
    const html = render(LINE);
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Sidebar preview: Claude Session 36% left"');
    expect(html).not.toMatch(/<(button|a|input)\b/);
  });

  test('says so when nothing is ticked', () => {
    expect(render([])).toContain(NOTHING_TICKED);
    expect(render(LINE)).not.toContain(NOTHING_TICKED);
  });

  test('does not call the line empty while a ticked limit may still arrive', () => {
    expect(render([], true)).not.toContain(NOTHING_TICKED);
    expect(render([], true, ['claude:five_hour'])).not.toContain(NOTHING_TICKED);
  });

  test('with every limit unticked there is nothing to wait for', () => {
    expect(render([], true, [])).toContain(NOTHING_TICKED);
  });
});
