import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AGENT_INSTALL_INFO, PLAN_CHOICES } from '@/lib/desktop-agent-install';
import { AgentChoiceRowView } from './agent-install';

function render(
  install: ComponentProps<typeof AgentChoiceRowView>['install'],
  { open = false }: { open?: boolean } = {},
): string {
  return renderToStaticMarkup(
    <AgentChoiceRowView
      row={{ id: 'opencode', label: 'OpenCode', plan: null, free: true, oneClick: true }}
      os="windows"
      open={open}
      isFirst
      install={install}
      onToggle={() => {}}
      onInstall={() => {}}
    />,
  );
}

const MB = 1024 * 1024;
const COMMAND = 'npm install -g opencode-ai';

describe('one-click agents', () => {
  it('are only ones that need no sign-in from a terminal afterwards', () => {
    const oneClick = PLAN_CHOICES.filter((choice) => choice.oneClick).map((choice) => choice.id);
    expect(oneClick).toContain('opencode');
    for (const id of oneClick) expect(AGENT_INSTALL_INFO[id].signIn, id).toBeUndefined();
  });
});

describe('AgentChoiceRowView', () => {
  it('shows only the manual steps where the machine cannot install it', () => {
    const html = render({ kind: 'unavailable' }, { open: true });
    expect(html).not.toContain('>Install<');
    expect(html).toContain(COMMAND);
  });

  it('offers Install on a closed row, and the command as the other way when open', () => {
    expect(render({ kind: 'offered' })).toContain('>Install<');
    const open = render({ kind: 'offered' }, { open: true });
    expect(open).toContain('or install manually by running this command in PowerShell:');
    expect(open).toContain(COMMAND);
  });

  it('shows the download instead of the steps while it runs', () => {
    const html = render(
      {
        kind: 'installing',
        progress: { phase: 'downloading', bytesDone: 29 * MB, bytesTotal: 58 * MB, errorCode: null },
      },
      { open: true },
    );
    expect(html).toContain('50%');
    expect(html).toContain('Downloading 29 MB of 58 MB');
    expect(html).not.toContain(COMMAND);
    expect(html).not.toContain('>Install<');
  });

  it('says why it failed, with a retry and the manual steps', () => {
    const html = render({ kind: 'failed', errorCode: 'no_space' }, { open: true });
    expect(html).toContain('free disk space');
    expect(html).toContain('>Try again<');
    expect(html).toContain(COMMAND);
  });
});
