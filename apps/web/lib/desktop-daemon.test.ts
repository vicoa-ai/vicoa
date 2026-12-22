import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { DAEMON_PROCESS_STATUSES } from './desktop-daemon';

describe('DAEMON_PROCESS_STATUSES', () => {
  it('lists the statuses the desktop shell reports', () => {
    const source = readFileSync(
      join(process.cwd(), '../../apps/desktop/src/daemon-manager.ts'),
      'utf8',
    );
    const union = source.match(/export type DaemonStatus =([\s\S]*?);/)?.[1] ?? '';
    const reported = [...union.matchAll(/\| '([a-z]+)'/g)].map((m) => m[1]);
    expect([...DAEMON_PROCESS_STATUSES].sort()).toEqual(reported.sort());
  });
});
