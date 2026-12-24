import { describe, expect, it, vi } from 'vitest';
import {
  failedInstall,
  followInstall,
  installFailureText,
  INTERRUPTED,
  LOST_CONTACT,
  machineSupportsAgentInstall,
  readInstallStart,
  readInstallStatus,
  type AgentInstallProgress,
  type AgentInstallStatus,
} from './agent-install-rpc';

const downloading: AgentInstallProgress = {
  phase: 'downloading',
  bytesDone: 10,
  bytesTotal: 100,
  errorCode: null,
};
const installed: AgentInstallProgress = { ...downloading, phase: 'installed', bytesDone: 100 };

function status(install: AgentInstallProgress | null, hasPinnedCopy = false): AgentInstallStatus {
  return { installable: true, hasPinnedCopy, install };
}

async function follow(answers: (AgentInstallStatus | Error)[], stopAfter = Infinity) {
  let clock = 0;
  let polls = 0;
  const onProgress = vi.fn();
  const result = await followInstall({
    readStatus: async () => {
      const answer = answers[Math.min(polls, answers.length - 1)];
      polls += 1;
      if (answer instanceof Error) throw answer;
      return answer;
    },
    onProgress,
    isStopped: () => polls >= stopAfter,
    wait: async (ms) => {
      clock += ms;
    },
    now: () => clock,
  });
  return { result, polls, onProgress };
}

describe('machineSupportsAgentInstall', () => {
  it('needs the daemon to advertise it', () => {
    expect(machineSupportsAgentInstall({ metadata: { capabilities: ['agent-install'] } })).toBe(true);
    expect(machineSupportsAgentInstall({ metadata: { capabilities: ['agent-scan'] } })).toBe(false);
    expect(machineSupportsAgentInstall(null)).toBe(false);
  });
});

describe('readInstallStart', () => {
  it('reads a started download', () => {
    expect(
      readInstallStart({ agent: 'opencode', phase: 'downloading', bytes_done: 0, bytes_total: 60504740 }),
    ).toEqual({ phase: 'downloading', bytesDone: 0, bytesTotal: 60504740, errorCode: null });
  });

  it('reads an agent that was there already', () => {
    expect(readInstallStart({ phase: 'installed', already_installed: true }).phase).toBe('installed');
  });

  it('reads a refusal as a failure with its code', () => {
    expect(readInstallStart({ error: 'no build', error_code: 'unsupported_platform' })).toEqual(
      failedInstall('unsupported_platform'),
    );
    expect(readInstallStart({ error: 'unknown RPC method' })).toEqual(failedInstall('unknown'));
  });
});

describe('readInstallStatus', () => {
  it('reads the offer and a running install', () => {
    expect(
      readInstallStatus(
        {
          installable: { opencode: { version: '1.18.18', size: 60504740 } },
          installs: { opencode: { phase: 'downloading', bytes_done: 5, bytes_total: 60504740 } },
        },
        'opencode',
      ),
    ).toEqual({
      installable: true,
      hasPinnedCopy: false,
      install: { phase: 'downloading', bytesDone: 5, bytesTotal: 60504740, errorCode: null },
    });
  });

  it('offers nothing when the machine has no build', () => {
    expect(readInstallStatus({ installable: {}, installs: {} }, 'opencode')).toEqual({
      installable: false,
      hasPinnedCopy: false,
      install: null,
    });
    expect(readInstallStatus({ error: 'unknown RPC method' }, 'opencode').installable).toBe(false);
  });

  it('tells the pinned copy from an older one', () => {
    const withCopy = (managed: string) =>
      readInstallStatus(
        { installable: { opencode: { version: '1.18.18', size: 1, managed_version: managed } } },
        'opencode',
      ).hasPinnedCopy;
    expect(withCopy('1.18.18')).toBe(true);
    expect(withCopy('1.17.0')).toBe(false);
  });
});

describe('followInstall', () => {
  it('reports progress until the install is done', async () => {
    const { result, onProgress } = await follow([
      status(downloading),
      status({ ...downloading, phase: 'unpacking' }),
      status(installed),
    ]);
    expect(result).toEqual(installed);
    expect(onProgress.mock.calls.map(([p]) => p.phase)).toEqual(['downloading', 'unpacking']);
  });

  it('ends with the reason when the install fails', async () => {
    const { result } = await follow([status(downloading), status(failedInstall('no_space'))]);
    expect(result).toEqual(failedInstall('no_space'));
  });

  it('rides out a dropped connection', async () => {
    const { result } = await follow([new Error('timeout'), new Error('not_connected'), status(installed)]);
    expect(result).toEqual(installed);
  });

  it('gives up on a machine that stays silent', async () => {
    const { result, polls } = await follow([new Error('timeout')]);
    expect(result).toEqual(failedInstall(LOST_CONTACT));
    expect(polls).toBeGreaterThan(30);
  });

  it('calls an install the daemon forgot interrupted, unless its copy is in place', async () => {
    expect((await follow([status(null)])).result).toEqual(failedInstall(INTERRUPTED));
    expect((await follow([status(null, true)])).result?.phase).toBe('installed');
  });

  it('stops without a result when the page goes away', async () => {
    const { result, polls } = await follow([status(downloading)], 2);
    expect(result).toBeNull();
    expect(polls).toBe(2);
  });
});

describe('installFailureText', () => {
  it('has a sentence for every code the daemon can send', () => {
    const codes = [
      'unknown_agent',
      'unsupported_platform',
      'download_failed',
      'checksum_mismatch',
      'unpack_failed',
      'verify_failed',
      'no_space',
      'write_failed',
    ];
    const fallback = installFailureText('something_new', 'OpenCode');
    for (const code of codes) {
      expect(installFailureText(code, 'OpenCode'), code).toContain('OpenCode');
      expect(installFailureText(code, 'OpenCode'), code).not.toBe(fallback);
    }
  });
});
