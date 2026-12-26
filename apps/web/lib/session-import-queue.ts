/**
 * The running import lives in this module, outside React, so it goes on while the
 * user moves from onboarding to the dashboard or closes the dialog that started
 * it.
 */

import { useSyncExternalStore } from 'react';

import { trackSessionsImported, type SessionImportEntry } from '@/lib/desktop-telemetry';
import { DaemonError, importSession, sessionsLabel, type ImportItem } from '@/lib/session-import';
import { toast } from '@/lib/toast';

export interface ImportProgress {
  total: number;
  /** Imported or failed. */
  done: number;
}

/** The daemon answers four RPCs at a time; the rest of the app needs some of them. */
const CONCURRENCY = 2;
/** Long enough for a dropped connection or a restarting daemon to come back. */
const RETRY_DELAY_MS = 5_000;
const SHOW_FULL_BAR_MS = 1_500;

interface QueuedImport {
  item: ImportItem;
  entry: SessionImportEntry;
}

interface Outcome {
  imported: number;
  failures: Error[];
}

let waiting: QueuedImport[] = [];
let known = new Set<string>();
let running = 0;
let progress: ImportProgress | null = null;
let outcomes = new Map<SessionImportEntry, Outcome>();
let leaveTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function publish(next: ImportProgress | null): void {
  progress = next;
  for (const listener of listeners) listener();
}

function keyOf(item: ImportItem): string {
  return `${item.machineId}:${item.agent}:${item.nativeId}`;
}

async function importWithRetry(item: ImportItem): Promise<Error | null> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await importSession(item);
      return null;
    } catch (error) {
      if (error instanceof DaemonError) return error;
      if (attempt === 2) return new Error('The import never got through', { cause: error });
      // Safe to send twice: the server returns the session the first one made.
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    }
  }
}

function finish(): void {
  const failures: Error[] = [];
  for (const [entry, outcome] of outcomes) {
    trackSessionsImported(entry, outcome.imported, outcome.failures.length);
    failures.push(...outcome.failures);
  }
  outcomes = new Map();
  known = new Set();
  if (failures.length > 0) {
    const [first] = failures;
    const same = failures.every(({ message }) => message === first.message);
    toast.error(`Couldn't import ${sessionsLabel(failures.length)}`, {
      description: same && first instanceof DaemonError ? first.message : undefined,
    });
  }
  leaveTimer = setTimeout(() => publish(null), SHOW_FULL_BAR_MS);
}

async function run(): Promise<void> {
  running += 1;
  for (let next = waiting.shift(); next; next = waiting.shift()) {
    const failure = await importWithRetry(next.item);
    const outcome = outcomes.get(next.entry) ?? { imported: 0, failures: [] };
    if (failure === null) outcome.imported += 1;
    else outcome.failures.push(failure);
    outcomes.set(next.entry, outcome);
    if (progress) publish({ ...progress, done: progress.done + 1 });
  }
  running -= 1;
  if (running === 0) finish();
}

export function startImport(items: ImportItem[], entry: SessionImportEntry): void {
  const idle = running === 0;
  const added = items.filter((item) => !known.has(keyOf(item)));
  if (added.length === 0) return;
  for (const item of added) known.add(keyOf(item));
  waiting.push(...added.map((item) => ({ item, entry })));
  clearTimeout(leaveTimer);
  publish(
    idle || !progress
      ? { total: added.length, done: 0 }
      : { ...progress, total: progress.total + added.length },
  );
  while (running < CONCURRENCY && waiting.length > 0) void run();
}

export function getImportProgress(): ImportProgress | null {
  return progress;
}

export function subscribeImportProgress(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useImportProgress(): ImportProgress | null {
  return useSyncExternalStore(subscribeImportProgress, getImportProgress, () => null);
}
