import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { DAEMON_FAILURES, DAEMON_PROCESS_STATUSES } from './desktop-daemon';

function shellUnion(name: string): (string | undefined)[] {
  const source = readFileSync(
    join(process.cwd(), '../../apps/desktop/src/daemon-manager.ts'),
    'utf8',
  );
  const union = source.match(new RegExp(`export type ${name} =([\\s\\S]*?);`))?.[1] ?? '';
  return [...union.matchAll(/\| '([a-z_]+)'/g)].map((m) => m[1]).sort();
}

describe('the desktop shell reports', () => {
  it('the statuses in DAEMON_PROCESS_STATUSES', () => {
    expect([...DAEMON_PROCESS_STATUSES].sort()).toEqual(shellUnion('DaemonStatus'));
  });

  it('the failures in DAEMON_FAILURES', () => {
    expect([...DAEMON_FAILURES].sort()).toEqual(shellUnion('DaemonFailure'));
  });
});
