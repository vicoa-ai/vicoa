import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';

import type { ProviderUsageGroup } from '@/lib/global-usage';
import { UsageAccounts, type SidebarChoice } from './usage-cards';

const NOW = Date.parse('2026-12-11T10:00:00Z');
const GROUPS: ProviderUsageGroup[] = [
  {
    provider: 'claude',
    tightest: 64,
    accounts: [
      {
        machineIds: ['a'],
        machineNames: ['alpha'],
        key: 'k1',
        label: null,
        plan: null,
        tightest: 64,
        windows: [
          { id: 'five_hour', label: 'Session', used_pct: 64, resets_at: null },
          { id: 'seven_day', label: 'Weekly', used_pct: 30, resets_at: null },
        ],
      },
    ],
  },
];

function render(choice?: SidebarChoice): string {
  return renderToStaticMarkup(
    <UsageAccounts groups={GROUPS} now={NOW} percentMode="used" choice={choice} variant={choice ? 'page' : 'popover'} />,
  );
}

const choice = (open: boolean): SidebarChoice => ({ keys: new Set(['claude:five_hour']), onToggle: () => {}, open });

describe('UsageAccounts', () => {
  test('each limit is a label around its own tick, named after its provider', () => {
    const labels = render(choice(true)).match(/<label.*?<\/label>/g) ?? [];
    expect(labels).toHaveLength(2);
    expect(labels[0]).toContain('aria-label="Show Claude Session in the sidebar"');
    expect(labels[0]).toContain('checked=""');
    expect(labels[0]).toContain('64%');
    expect(labels[1]).toContain('aria-label="Show Claude Weekly in the sidebar"');
    expect(labels[1]).not.toContain('checked=""');
  });

  test('a closed choice, or none, draws the figures without ticks', () => {
    for (const html of [render(choice(false)), render()]) {
      expect(html).not.toContain('type="checkbox"');
      expect(html).not.toContain('cursor-pointer');
      expect(html).toContain('64%');
    }
  });
});
