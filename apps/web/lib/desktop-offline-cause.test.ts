import { describe, expect, it } from 'vitest';

import { desktopOfflineCause } from './desktop-offline-cause';

describe('desktopOfflineCause', () => {
  it.each(['idle', 'starting', 'restarting'] as const)(
    'does not call a daemon that is %s stopped',
    (daemon) => {
      expect(desktopOfflineCause({ daemon, status: null }, 'mac', null)).toBe('starting');
    },
  );

  it('is still starting while the running daemon registers', () => {
    expect(desktopOfflineCause({ daemon: 'running', status: 'connecting' }, 'mac', null)).toBe(
      'starting',
    );
  });

  it.each(['failed', 'stopped'] as const)('is stopped once the daemon has %s', (daemon) => {
    expect(desktopOfflineCause({ daemon, status: null }, 'mac', 'mac')).toBe('stopped');
  });

  it('is reconnecting when this computer had connected', () => {
    expect(desktopOfflineCause({ daemon: 'running', status: 'connected' }, 'mac', 'mac')).toBe(
      'reconnecting',
    );
  });

  it('names a rejected sign-in', () => {
    expect(desktopOfflineCause({ daemon: 'running', status: 'auth_failed' }, 'mac', 'mac')).toBe(
      'signed_out',
    );
  });

  it.each(['server', 'mac', null])(
    'says the plan is full whichever machine is picked (%s)',
    (machineId) => {
      const refused = { daemon: 'running', status: 'machine_limit' } as const;
      expect(desktopOfflineCause(refused, machineId, 'mac')).toBe('plan_full');
      expect(desktopOfflineCause(refused, machineId, null)).toBe('plan_full');
    },
  );

  it.each(['starting', 'failed'] as const)(
    'says nothing about this computer when another one is picked (daemon %s)',
    (daemon) => {
      expect(desktopOfflineCause({ daemon, status: null }, 'server', 'mac')).toBe('unknown');
    },
  );

  it.each([
    ['failed', null, 'stopped'],
    ['starting', null, 'starting'],
    ['running', 'connecting', 'starting'],
    ['running', 'auth_failed', 'signed_out'],
  ] as const)(
    'speaks about this computer when the account has no machine (daemon %s, cloud %s)',
    (daemon, status, cause) => {
      expect(desktopOfflineCause({ daemon, status }, null, null)).toBe(cause);
      expect(desktopOfflineCause({ daemon, status }, null, 'mac')).toBe(cause);
    },
  );

  it('does not call a connected daemon offline before its machine is listed', () => {
    expect(desktopOfflineCause({ daemon: 'running', status: 'connected' }, null, 'mac')).toBe(
      'unknown',
    );
    expect(desktopOfflineCause({ daemon: 'running', status: 'connected' }, null, null)).toBe(
      'unknown',
    );
  });

  it('does not guess without a shell, or before the daemon says who it is', () => {
    expect(desktopOfflineCause({ daemon: null, status: null }, 'mac', null)).toBe('unknown');
    expect(desktopOfflineCause({ daemon: 'running', status: 'connected' }, 'mac', null)).toBe(
      'unknown',
    );
  });
});
