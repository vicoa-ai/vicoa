import type {
  WorktreeRunSetupResult,
  WorktreeSetupStatus,
} from '@/components/files-git-panel/rpc';
import { RpcError } from '@/lib/ws-client';

export type KnownSetupStatus = Exclude<WorktreeSetupStatus, { status: 'none' }>;

/** Setup is `npm ci`-scale: 1.5s is responsive without hammering the daemon's WS. */
export const POLL_MS = 1500;
export const START_GRACE_MS = 10_000;
/** A success older than this isn't news on a page load; a failure stays until retried or dismissed. */
export const RECENT_MS = 2 * 60 * 1000;

export type SetupRefusal = 'untrusted' | 'error';

export type SetupRunNotice =
  | { instanceId: string; outcome: 'started' }
  | { instanceId: string; outcome: 'refused'; reason: SetupRefusal };

// The new-session hand-off (workspace shell) starts the run; the badge (chat
// header) shows it. Neither renders the other, so they meet here.
const noticeListeners = new Set<(notice: SetupRunNotice) => void>();

export function onSetupRunNotice(listener: (notice: SetupRunNotice) => void): () => void {
  noticeListeners.add(listener);
  return () => {
    noticeListeners.delete(listener);
  };
}

function announce(notice: SetupRunNotice): void {
  for (const listener of noticeListeners) listener(notice);
}

/** Tell `instanceId`'s badge how a `worktree-run-setup` call went; a call with no commands to run sends nothing. */
export async function reportSetupRun(
  instanceId: string,
  run: Promise<WorktreeRunSetupResult>,
): Promise<void> {
  let result: WorktreeRunSetupResult;
  try {
    result = await run;
  } catch (err) {
    const reason: SetupRefusal =
      err instanceof RpcError && err.code === 'untrusted' ? 'untrusted' : 'error';
    announce({ instanceId, outcome: 'refused', reason });
    return;
  }
  if (result.started || result.already_running) {
    announce({ instanceId, outcome: 'started' });
  }
}

export interface SetupBadgeView {
  status: KnownSetupStatus | null;
  refusal: SetupRefusal | null;
  runIsNews: boolean;
}

export const EMPTY_SETUP_VIEW: SetupBadgeView = { status: null, refusal: null, runIsNews: false };

export interface SetupBadgeModel {
  refresh(): void;
  expectRun(): void;
  stop(): void;
}

/**
 * The badge's state for one session's worktree. `fetchStatus` answers null for
 * no run recorded or a failed read; after `expectRun` a null keeps it polling
 * for up to `START_GRACE_MS`.
 */
export function createSetupBadgeModel({
  instanceId,
  fetchStatus,
  onChange,
}: {
  instanceId: string | null;
  fetchStatus: () => Promise<KnownSetupStatus | null>;
  onChange: (view: SetupBadgeView) => void;
}): SetupBadgeModel {
  let view = EMPTY_SETUP_VIEW;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let reading = false;
  let generation = 0;
  let expectUntil = 0;

  const set = (next: Partial<SetupBadgeView>) => {
    view = { ...view, ...next };
    onChange(view);
  };

  const read = async () => {
    timer = null;
    const gen = generation;
    reading = true;
    let status: KnownSetupStatus | null;
    try {
      status = await fetchStatus();
    } catch {
      status = null;
    }
    if (stopped || gen !== generation) return;
    reading = false;
    set({ status, runIsNews: view.runIsNews || status?.status === 'running' });
    if (status?.status === 'running' || (status === null && Date.now() < expectUntil)) {
      timer = setTimeout(() => void read(), POLL_MS);
    } else {
      expectUntil = 0;
    }
  };

  const expectRun = () => {
    if (stopped) return;
    generation += 1;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    expectUntil = Date.now() + START_GRACE_MS;
    set({ refusal: null, runIsNews: true });
    void read();
  };

  const unlisten = onSetupRunNotice((notice) => {
    if (stopped || instanceId === null || notice.instanceId !== instanceId) return;
    if (notice.outcome === 'started') expectRun();
    else set({ refusal: notice.reason });
  });

  return {
    refresh() {
      if (stopped || timer !== null || reading) return;
      void read();
    },
    expectRun,
    stop() {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      unlisten();
    },
  };
}

export function setupBadgeDisplay(
  view: SetupBadgeView,
  now: number,
): { kind: 'badge'; label: string } | { kind: 'refused'; label: string; detail: string } | null {
  if (view.refusal !== null) {
    return {
      kind: 'refused',
      label: 'Setup didn’t start',
      detail:
        view.refusal === 'untrusted'
          ? 'The machine didn’t run this repository’s setup commands because they aren’t approved there.'
          : 'The machine couldn’t start this repository’s setup commands.',
    };
  }
  const status = view.status;
  if (status === null) return null;
  if (
    status.status === 'succeeded' &&
    !view.runIsNews &&
    status.finished_at !== null &&
    now - status.finished_at * 1000 > RECENT_MS
  ) {
    return null;
  }
  if (status.status === 'succeeded') return { kind: 'badge', label: 'Setup done' };
  if (status.status === 'failed') return { kind: 'badge', label: 'Setup failed' };
  const finished = status.commands.filter((c) => c.status === 'ok').length;
  const runningIndex = status.commands.find((c) => c.status === 'running')?.index ?? null;
  return { kind: 'badge', label: `Setup ${runningIndex ?? finished + 1}/${status.total}` };
}
