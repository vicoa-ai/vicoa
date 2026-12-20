'use client';

import { useCallback, useEffect, useState } from 'react';
import { reportSetupRun } from '@/components/dashboard/worktree-setup-watch';
import { rpcWorktreeRunSetup, rpcWorktreeTrustGrant } from './rpc';
import type { PendingWorktreeCommands } from './worktree-setup-confirm-dialog';

/** A `Record<string, string>` (e.g. the worktree hook env from the daemon), or
 *  `{}` for anything else — so a malformed hand-off can't inject odd values. */
function asStringRecord(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

/** POSIX single-quote a value so spaces/specials survive being typed into a shell. */
function shSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** `export K='v' … && ` prefix (empty when no vars) so the setup command chain —
 *  and the interactive shell left after it — sees the VICOA_* hook env. The
 *  terminal shell doesn't inherit it the way the daemon engine's subprocess does. */
function envExportPrefix(env: Record<string, string>): string {
  const pairs = Object.entries(env).filter(([, v]) => v.length > 0);
  if (pairs.length === 0) return '';
  return `export ${pairs.map(([k, v]) => `${k}=${shSingleQuote(v)}`).join(' ')} && `;
}

export type PendingWorktreeSetup = PendingWorktreeCommands & {
  sourceRepo: string;
  env: Record<string, string>;
  daemonRuns: boolean;
  worktreePath: string;
};

interface Args {
  instanceId: string;
  /** The machine the daemon RPCs go to (`'local'` when unknown). */
  machineId: string;
  cwd: string | null;
  /** The legacy path, for an old daemon that never runs setup itself: type
   *  this line into a new terminal. Null where no terminal is offered (the
   *  daemon RPC runs it instead). */
  runInTerminal: ((input: string) => void) | null;
}

/**
 * A freshly-created worktree may carry setup commands (committed vicoa.json)
 * the daemon did NOT run, handed over by the new-session page via
 * sessionStorage. Consume the hand-off once, then clear it so a later visit
 * or remount never reruns setup. Untrusted → ask first (the normal case now:
 * a trusted repo's setup already runs on the daemon and no commands are
 * handed over). Trusted + commands only happens with an old daemon → run them
 * straight away, the legacy way.
 *
 * The daemon is the executor: it runs setup in the background on the machine
 * and the header's WorktreeSetupBadge shows the progress. `daemonRuns` false
 * means an OLD daemon: there the commands are typed into a new terminal
 * (stop-on-failure via `&&`, interactive shell left after), or, with no
 * terminal, sent through the same daemon RPC. `sourceRepo` is the config
 * source + trust key; `worktreePath` is the worktree root (the session's cwd
 * may be a subfolder of it for monorepo sessions).
 */
export function useWorktreeSetupHandoff({ instanceId, machineId, cwd, runInTerminal }: Args) {
  const startWorktreeSetup = useCallback(
    (
      commands: string[],
      sourceRepo: string,
      env: Record<string, string>,
      opts: { daemonRuns: boolean; worktreePath: string },
    ) => {
      if (!cwd) return;
      if (!opts.daemonRuns && runInTerminal) {
        runInTerminal(`${envExportPrefix(env)}${commands.join(' && ')}\r`);
        return;
      }
      if (sourceRepo) {
        void reportSetupRun(
          instanceId,
          rpcWorktreeRunSetup(machineId, opts.worktreePath || cwd, sourceRepo),
        );
      }
    },
    [cwd, runInTerminal, machineId, instanceId],
  );

  // Untrusted committed vicoa.json awaiting the user's confirm (a cloned repo
  // could ship a malicious setup command); null when nothing is pending.
  const [pending, setPending] = useState<PendingWorktreeSetup | null>(null);

  useEffect(() => {
    if (!cwd || typeof window === 'undefined') return;
    const key = `vicoa.session.${instanceId}.setupCommands`;
    let raw: string | null;
    try {
      raw = window.sessionStorage.getItem(key);
      if (raw !== null) window.sessionStorage.removeItem(key);
    } catch {
      return; // sessionStorage unavailable — setup just won't auto-run
    }
    if (raw === null) return;
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof payload !== 'object' || payload === null) return;
    const read = (name: string): unknown =>
      name in payload ? Object.getOwnPropertyDescriptor(payload, name)?.value : undefined;
    const commands = read('commands');
    const teardownCommands = read('teardownCommands');
    const setup = Array.isArray(commands)
      ? commands.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
      : [];
    if (setup.length === 0) return;
    const teardown = Array.isArray(teardownCommands)
      ? teardownCommands.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
      : null;
    const sourceRepo = read('sourceRepo');
    const worktreePath = read('worktreePath');
    const repo = typeof sourceRepo === 'string' ? sourceRepo : '';
    const envMap = asStringRecord(read('env'));
    const opts = {
      daemonRuns: read('daemonRuns') === true,
      worktreePath: typeof worktreePath === 'string' ? worktreePath : '',
    };
    if (read('trusted') === true) {
      startWorktreeSetup(setup, repo, envMap, opts);
    } else {
      setPending({ commands: setup, teardownCommands: teardown, sourceRepo: repo, env: envMap, ...opts });
    }
  }, [cwd, instanceId, startWorktreeSetup]);

  // Confirm → trust the repo's commands for next time (persisted daemon-side,
  // per repo/machine; the grant covers the lists shown here, so a later change
  // asks again) and run setup now. With the daemon as executor the grant must
  // land before the run (the RPC is trust-gated); on the legacy terminal path a
  // grant failure (daemon offline) still runs it this once and the next spawn
  // re-asks.
  const confirm = useCallback(async () => {
    const p = pending;
    if (!p) return;
    setPending(null);
    if (p.sourceRepo) {
      try {
        await rpcWorktreeTrustGrant(machineId, p.sourceRepo, {
          setup: p.commands,
          teardown: p.teardownCommands,
        });
      } catch {
        /* grant failed — run once anyway; trust just isn't remembered */
      }
    }
    startWorktreeSetup(p.commands, p.sourceRepo, p.env, {
      daemonRuns: p.daemonRuns,
      worktreePath: p.worktreePath,
    });
  }, [pending, machineId, startWorktreeSetup]);

  const cancel = useCallback(() => setPending(null), []);

  return { pending, confirm, cancel };
}
