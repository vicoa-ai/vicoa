/**
 * The running import lives in this module, outside React, so it goes on while the
 * user moves from onboarding to the dashboard or closes the dialog that started
 * it.
 */

import { useSyncExternalStore } from 'react';

import { trackSessionsImported, type SessionImportEntry } from '@/lib/desktop-telemetry';
import {
  DaemonError,
  importKey,
  importSession,
  sessionsLabel,
  type ImportItem,
} from '@/lib/session-import';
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

export type ImportState = { phase: 'importing' } | { phase: 'done'; instanceId: string };

let stateByImportKey: ReadonlyMap<string, ImportState> = new Map();
const stateListeners = new Set<() => void>();

function setImportState(item: ImportItem, state: ImportState | null): void {
  const next = new Map(stateByImportKey);
  if (state) next.set(importKey(item), state);
  else next.delete(importKey(item));
  stateByImportKey = next;
  for (const listener of stateListeners) listener();
}

async function importWithRetry(item: ImportItem): Promise<string | Error> {
  setImportState(item, { phase: 'importing' });
  for (let attempt = 1; ; attempt += 1) {
    try {
      const instanceId = await importSession(item);
      setImportState(item, { phase: 'done', instanceId });
      return instanceId;
    } catch (error) {
      const failure =
        error instanceof DaemonError
          ? error
          : attempt === 2
            ? new Error('The import never got through', { cause: error })
            : null;
      if (failure) {
        setImportState(item, null);
        return failure;
      }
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
    const result = await importWithRetry(next.item);
    const outcome = outcomes.get(next.entry) ?? { imported: 0, failures: [] };
    if (result instanceof Error) outcome.failures.push(result);
    else outcome.imported += 1;
    outcomes.set(next.entry, outcome);
    if (progress) publish({ ...progress, done: progress.done + 1 });
  }
  running -= 1;
  if (running === 0) finish();
}

export function startImport(items: ImportItem[], entry: SessionImportEntry): void {
  const idle = running === 0;
  const added = items.filter((item) => !known.has(importKey(item)));
  if (added.length === 0) return;
  for (const item of added) {
    known.add(importKey(item));
    setImportState(item, { phase: 'importing' });
  }
  waiting.push(...added.map((item) => ({ item, entry })));
  clearTimeout(leaveTimer);
  publish(
    idle || !progress
      ? { total: added.length, done: 0 }
      : { ...progress, total: progress.total + added.length },
  );
  while (running < CONCURRENCY && waiting.length > 0) void run();
}

export async function importNow(item: ImportItem, entry: SessionImportEntry): Promise<string> {
  const result = await importWithRetry(item);
  const failed = result instanceof Error;
  trackSessionsImported(entry, failed ? 0 : 1, failed ? 1 : 0);
  if (failed) throw result;
  return result;
}

export function getImportStates(): ReadonlyMap<string, ImportState> {
  return stateByImportKey;
}

function subscribeImportStates(listener: () => void): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

export function useImportStates(): ReadonlyMap<string, ImportState> {
  return useSyncExternalStore(subscribeImportStates, getImportStates, getImportStates);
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
