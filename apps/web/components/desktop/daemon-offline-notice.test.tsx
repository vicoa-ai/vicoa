import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DAEMON_FAILURES } from '@/lib/desktop-daemon';
import { DaemonOfflineNoticeView, daemonReport } from './daemon-offline-notice';

type Props = ComponentProps<typeof DaemonOfflineNoticeView>;

function render(cause: Props['cause'], props: Partial<Props> = {}): string {
  return renderToStaticMarkup(
    <DaemonOfflineNoticeView
      cause={cause}
      failure={null}
      retrying={false}
      restarting={false}
      restartFailed={false}
      onRestart={() => {}}
      onReport={() => {}}
      onSeeOptions={() => {}}
      {...props}
    />,
  );
}

describe('daemonReport', () => {
  it('carries what is needed to look into it', () => {
    const report = daemonReport('crashed', 'Daemon exited (code=1)', '0.2.14');
    expect(report).toContain('Reason: crashed');
    expect(report).toContain('Error: Daemon exited (code=1)');
    expect(report).toContain('App version: 0.2.14');
  });

  it('leaves room to write in the dialog, which takes 1000 characters', () => {
    expect(daemonReport('crashed', 'x'.repeat(5000), '0.2.14').length).toBeLessThan(700);
  });
});

describe('DaemonOfflineNoticeView', () => {
  it.each(['starting', 'stopped'] as const)('offers only a restart while %s', (cause) => {
    const html = render(cause, { failure: 'crashed' });
    expect(html).toContain('>Restart</button>');
    expect(html).not.toContain('Report issue');
  });

  it('offers no restart while a live daemon reconnects, which would end its sessions', () => {
    expect(render('reconnecting')).not.toContain('<button');
  });

  it('offers no restart for a rejected sign-in', () => {
    expect(render('signed_out')).not.toContain('<button');
  });

  it('leads to the ways out when the plan is full, where a restart is refused again', () => {
    const html = render('plan_full');
    expect(html).toContain('>See options</button>');
    expect(html).not.toContain('Restart');
  });

  it.each(['starting', 'stopped'] as const)('cannot be pressed twice while %s', (cause) => {
    const html = render(cause, { restarting: true });
    expect(html).toContain('Restarting…');
    expect(html).toContain('disabled=""');
  });

  it.each([...DAEMON_FAILURES, null])(
    'says why and takes a report once a restart has not helped (%s)',
    (failure) => {
      const html = render('stopped', { failure, restartFailed: true });
      expect(html).toContain('still can&#x27;t start');
      expect(html).toContain('>Report issue</button>');
      expect(html).toContain('>Restart</button>');
    },
  );

  it('says the start is slow once the app is on its second attempt', () => {
    expect(render('starting')).toContain('still starting up');
    const html = render('starting', { retrying: true });
    expect(html).toContain('taking longer than usual to start');
    expect(html).toContain('Trying again now.');
  });

  it('does not call a restart failed while the app is still retrying', () => {
    const html = render('starting', { failure: 'crashed', restartFailed: true });
    expect(html).toContain('still starting up');
    expect(html).not.toContain('Report issue');
  });
});
