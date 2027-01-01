/**
 * One workspace's files: the folder listings, the open files' buffers (content,
 * unsaved edits, save state) and their diff baselines, for one folder on one
 * machine. Shared by everything that shows that workspace's files, so two
 * chats in the same worktree read and edit the same buffer instead of two
 * copies that overwrite each other.
 *
 * Which files are open, in what order, and how each is shown (edit or diff,
 * preview, scroll position) is not kept here: that belongs to whoever shows
 * them. They `open` a path under a holder id and `release` it when its tab
 * goes away; a buffer lives while any holder keeps it, and an unsaved edit
 * outlives its holders until it is saved or discarded. Unsaved edits are also
 * kept on this device ({@link DraftStorage}), so a reload or restart finds them.
 *
 * A plain store (subscribe + immutable snapshot, like lib/message-store.ts),
 * so it runs and tests without React. `getWorkspaceFiles` hands out the one
 * instance per workspace, wired to the daemon's file RPCs.
 */

import {
  isWriteConflict,
  rpcGitShowFile,
  rpcListFiles,
  rpcReadFile,
  rpcStatFile,
  rpcWriteFile,
  type FileEntry,
  type GitShowFileResult,
  type ReadFileResult,
  type StatFileResult,
  type WriteConflict,
  type WriteFileResult,
} from './rpc';
import { z } from 'zod';
import { PollBackoff, isDaemonUnreachable } from './stat-poll';
import { mediaMimeType } from './file-icon';
import type { DiffBase, DiffBaseRef, OpenFile } from './file-tabs';
import { submoduleCwd } from './concurrency';
import { repoPath } from './git-repos';
import type { FileBaseRef } from '@/lib/workspace/layout';
import { RpcError } from '@/lib/ws-client';

/** How often open editable files are stat-polled for an on-disk change. */
export const POLL_MS = 2500;
/** Debounce before an autosave fires after the last keystroke. */
export const AUTOSAVE_MS = 1000;
/** At most this long between a keystroke and its draft reaching this device. */
export const DRAFT_PERSIST_MS = 300;

/** One open file's content and editing state. */
export interface FileBuffer {
  path: string;
  loading: boolean;
  result: ReadFileResult | null;
  error: string | null;
  /** Edit mode is on: the source view is an editor, not read-only. */
  editing: boolean;
  /** In-progress buffer while editing; `null` when not editing. */
  draft: string | null;
  /** `draft` differs from the last loaded/saved content. */
  dirty: boolean;
  /** A write is in flight. */
  saving: boolean;
  /** Last hard save error code; `null` when clear. */
  saveError: string | null;
  /** The `content_hash` the draft is based on: the conflict base sent on save,
   *  and what the poll compares against to spot an on-disk change. */
  baseHash: string | null;
  /** The file changed on disk under an unsaved edit (poll or conflict). */
  externalChange: boolean;
}

export interface WorkspaceFilesSnapshot {
  /** Folder → its entries; `null` while a first load is in flight. */
  listings: ReadonlyMap<string, FileEntry[] | null>;
  listingErrors: ReadonlyMap<string, string>;
  rootError: string | null;
  buffers: ReadonlyMap<string, FileBuffer>;
  /** Diff baselines, by {@link baseKey}. */
  bases: ReadonlyMap<string, DiffBase>;
}

/** The daemon calls the store makes, bound to its machine and folder. */
export interface WorkspaceFilesRpc {
  listFiles(path: string): Promise<{ entries: FileEntry[] }>;
  readFile(path: string): Promise<ReadFileResult>;
  statFile(path: string): Promise<StatFileResult>;
  writeFile(
    path: string,
    content: string,
    baseHash: string | null,
    force: boolean,
  ): Promise<WriteFileResult | WriteConflict>;
  /** `path` at `ref` in the repository at `repo` (a folder of the workspace,
   *  `''` for the workspace's own), named from that repository's root. */
  gitShowFile(path: string, ref: string, repo: string): Promise<GitShowFileResult>;
}

export interface StoredDraft {
  draft: string;
  baseHash: FileBuffer['baseHash'];
}

/** Where one workspace's unsaved edits are kept between runs, by path. */
export interface DraftStorage {
  read(path: string): StoredDraft | null;
  write(path: string, stored: StoredDraft): void;
  remove(path: string): void;
}

/** Page signals, preferences and draft storage, injectable so the store runs
 *  under test. */
export interface WorkspaceFilesEnv {
  /** True while nobody can see the page (the poll skips those ticks). */
  pageHidden(): boolean;
  /** Subscribe to the page becoming visible again; returns the unsubscribe. */
  onPageVisible(fn: () => void): () => void;
  /** Subscribe to the page going away (reload, quit); returns the unsubscribe. */
  onPageHide(fn: () => void): () => void;
  autosaveEnabled(): boolean;
  drafts: DraftStorage;
}

export const EMPTY_WORKSPACE_FILES: WorkspaceFilesSnapshot = {
  listings: new Map(),
  listingErrors: new Map(),
  rootError: null,
  buffers: new Map(),
  bases: new Map(),
};

export function baseKey(path: string, ref: FileBaseRef, repo = ''): string {
  const revision = typeof ref === 'string' ? ref : `${ref.commit}\u0000${ref.path ?? ''}`;
  return `${revision}\u0000${repo}\u0000${path}`;
}

function loadingBuffer(path: string): FileBuffer {
  return {
    path,
    loading: true,
    result: null,
    error: null,
    editing: false,
    draft: null,
    dirty: false,
    saving: false,
    saveError: null,
    baseHash: null,
    externalChange: false,
  };
}

function errorCode(err: unknown): string {
  return err instanceof RpcError ? err.code : 'unknown';
}

export class WorkspaceFiles {
  private snap: WorkspaceFilesSnapshot = EMPTY_WORKSPACE_FILES;
  private readonly listeners = new Set<() => void>();
  private readonly saveListeners = new Set<() => void>();
  /** path → the holders keeping its buffer open. */
  private readonly holders = new Map<string, Set<string>>();
  /** path → the holders showing it right now (polled even when read-only). */
  private readonly shown = new Map<string, Set<string>>();
  private readonly autosaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly draftTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly savingPaths = new Set<string>();
  private readonly resavePaths = new Set<string>();
  private readonly pollBackoff = new PollBackoff();
  private pollInFlight = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private offVisible: (() => void) | null = null;

  constructor(
    private readonly rpc: WorkspaceFilesRpc,
    private readonly env: WorkspaceFilesEnv,
  ) {
    env.onPageHide(() => this.flushDrafts());
  }

  // ── Subscription ─────────────────────────────────────────────────────────

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): WorkspaceFilesSnapshot => this.snap;

  onSaved(listener: () => void): () => void {
    this.saveListeners.add(listener);
    return () => {
      this.saveListeners.delete(listener);
    };
  }

  private commit(patch: Partial<WorkspaceFilesSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const listener of this.listeners) listener();
  }

  private patchBuffer(path: string, patch: Partial<Omit<FileBuffer, 'path'>>): void {
    const current = this.snap.buffers.get(path);
    // A late result for a file nobody holds any more is dropped.
    if (!current) return;
    const buffers = new Map(this.snap.buffers);
    buffers.set(path, { ...current, ...patch, path });
    this.commit({ buffers });
  }

  private setBase(path: string, key: string, base: DiffBase): void {
    if (!this.snap.buffers.has(path)) return;
    const bases = new Map(this.snap.bases);
    bases.set(key, base);
    this.commit({ bases });
  }

  // ── Listings ─────────────────────────────────────────────────────────────

  /** Load one folder's entries. A refresh keeps the cached entries on screen
   *  until the new ones arrive, so a failed refresh never wipes good data. */
  fetchListing = async (path: string): Promise<void> => {
    if (!Array.isArray(this.snap.listings.get(path))) {
      const listings = new Map(this.snap.listings);
      listings.set(path, null);
      this.commit({ listings });
    }
    try {
      const result = await this.rpc.listFiles(path);
      const listings = new Map(this.snap.listings);
      listings.set(path, result.entries);
      const patch: Partial<WorkspaceFilesSnapshot> = { listings };
      if (this.snap.listingErrors.has(path)) {
        const listingErrors = new Map(this.snap.listingErrors);
        listingErrors.delete(path);
        patch.listingErrors = listingErrors;
      }
      if (path === '') patch.rootError = null;
      this.commit(patch);
    } catch (err) {
      const code = errorCode(err);
      const patch: Partial<WorkspaceFilesSnapshot> = {};
      if (this.snap.listings.get(path) === null) {
        // Drop the placeholder; a cached array stays.
        const listings = new Map(this.snap.listings);
        listings.delete(path);
        patch.listings = listings;
      }
      if (path === '') {
        patch.rootError = code;
      } else {
        const listingErrors = new Map(this.snap.listingErrors);
        listingErrors.set(path, code);
        patch.listingErrors = listingErrors;
      }
      this.commit(patch);
    }
  };

  /** Read again the root, once something has asked for it, and `dirs`. */
  refreshListings(dirs: Iterable<string>): void {
    if (this.snap.listings.has('') || this.snap.rootError !== null) void this.fetchListing('');
    for (const path of dirs) void this.fetchListing(path);
  }

  // ── Buffers ──────────────────────────────────────────────────────────────

  /**
   * Keep `path` open for `holder`, loading it if nobody had it yet. A buffer
   * another holder already has refreshes in place (no skeleton) unless it
   * holds unsaved edits; one that failed to load tries again.
   */
  open(path: string, holder: string): void {
    const set = this.holders.get(path) ?? new Set<string>();
    const fresh = !set.has(holder);
    set.add(holder);
    this.holders.set(path, set);
    this.startPolling();
    const buffer = this.snap.buffers.get(path);
    if (!buffer) {
      const buffers = new Map(this.snap.buffers);
      buffers.set(path, loadingBuffer(path));
      this.commit({ buffers });
      void this.load(path);
      return;
    }
    if (buffer.loading) return;
    if (buffer.error !== null || buffer.result === null) {
      void this.reload(path);
      return;
    }
    if (fresh && !buffer.dirty && !buffer.saving) void this.takeDiskContent(path);
  }

  /** `holder` no longer shows `path`. The last holder out drops the buffer
   *  and its baselines, unless it holds unsaved edits or a save is in flight:
   *  those stay, and the next `open` shows them again. To throw an edit away,
   *  {@link discardDraft} first. */
  release(path: string, holder: string): void {
    this.setShown(path, holder, false);
    const set = this.holders.get(path);
    if (!set) return;
    set.delete(holder);
    if (set.size > 0) return;
    this.holders.delete(path);
    this.dropIfUnused(path);
    if (this.holders.size === 0) this.stopPolling();
  }

  heldOnlyBy(path: string, holder: string): boolean {
    const set = this.holders.get(path);
    return set?.size === 1 && set.has(holder);
  }

  private dropIfUnused(path: string): void {
    const buffer = this.snap.buffers.get(path);
    if (!buffer || this.holds(path) || buffer.dirty || buffer.saving) return;
    this.clearBookkeeping(path);
    const buffers = new Map(this.snap.buffers);
    buffers.delete(path);
    const bases = new Map([...this.snap.bases].filter(([key]) => !key.endsWith(`\u0000${path}`)));
    this.commit({ buffers, bases });
  }

  /** Whether `holder` has `path` on screen. A file on screen is polled for
   *  on-disk changes even when it isn't editable. */
  setShown(path: string, holder: string, shown: boolean): void {
    const set = this.shown.get(path) ?? new Set<string>();
    if (shown) set.add(holder);
    else set.delete(holder);
    if (set.size > 0) this.shown.set(path, set);
    else this.shown.delete(path);
  }

  holds(path: string): boolean {
    return (this.holders.get(path)?.size ?? 0) > 0;
  }

  /** Read `path` into its buffer. Editable text files open ready to edit, on
   *  top of the draft this device kept for them, if any. */
  private async load(path: string): Promise<void> {
    try {
      const result = await this.rpc.readFile(path);
      const editable = typeof result.content_hash === 'string' && mediaMimeType(path) === null;
      const stored = editable ? this.env.drafts.read(path) : null;
      if (stored && stored.draft !== result.content) {
        this.patchBuffer(path, {
          loading: false,
          result,
          error: null,
          baseHash: stored.baseHash,
          editing: true,
          draft: stored.draft,
          dirty: true,
          externalChange: stored.baseHash !== result.content_hash,
          saveError: null,
        });
        return;
      }
      if (stored) this.env.drafts.remove(path);
      this.patchBuffer(path, {
        loading: false,
        result,
        error: null,
        baseHash: result.content_hash ?? null,
        editing: editable,
        draft: editable ? result.content : null,
        dirty: false,
        externalChange: false,
        saveError: null,
      });
    } catch (err) {
      this.patchBuffer(path, { loading: false, result: null, error: errorCode(err) });
    }
  }

  /** Back to a loading placeholder, then read it again. */
  async reload(path: string): Promise<void> {
    if (!this.snap.buffers.has(path)) return;
    this.patchBuffer(path, { loading: true, result: null, error: null });
    await this.load(path);
  }

  /** Take the on-disk content in place, with no loading skeleton (a clean
   *  buffer the poll saw change, or the banner's Reload). */
  takeDiskContent = async (path: string): Promise<void> => {
    try {
      const result = await this.rpc.readFile(path);
      const current = this.snap.buffers.get(path);
      if (!current) return;
      const base = result.content_hash ?? null;
      this.patchBuffer(
        path,
        current.editing
          ? {
              result,
              error: null,
              loading: false,
              baseHash: base,
              draft: result.content,
              dirty: false,
              externalChange: false,
            }
          : { result, error: null, loading: false, baseHash: base, externalChange: false },
      );
      this.syncStoredDraft(path);
    } catch {
      // Transient (offline, momentarily gone): leave it; the poll retries.
    }
  };

  // ── Diff baselines ───────────────────────────────────────────────────────

  /** Load the baseline unless it's loading; a failed one retries. One already
   *  loaded is read again, as a commit moves `HEAD` and staging moves the
   *  index; only the merge base with a branch is a fixed commit. */
  ensureBase(path: string, ref: FileBaseRef, repo = ''): void {
    const base = this.snap.bases.get(baseKey(path, ref, repo));
    if (base?.loading || (base?.error === null && typeof ref === 'object')) return;
    void this.fetchBase(path, ref, repo);
  }

  /** Load `path` at `ref` as the diff's read-only original. A path absent there
   *  (new, untracked, nothing staged) is an empty original; binary/truncated/
   *  old-daemon answers set `error`, and the viewer falls back to the read-only
   *  inline diff. An answer already in stays on screen while it is read again,
   *  and when that fails. */
  fetchBase = async (path: string, ref: FileBaseRef, repo = ''): Promise<void> => {
    const key = baseKey(path, ref, repo);
    const current = this.snap.bases.get(key);
    const settled = current?.loading === false ? current : undefined;
    if (!settled) this.setBase(path, key, { loading: true, content: '', error: null });
    const branch = typeof ref === 'object' ? ref : null;
    const revision = branch ? branch.commit : ref === 'index' ? '' : 'HEAD';
    try {
      const res = await this.rpc.gitShowFile(branch?.path ?? repoPath(repo, path), revision, repo);
      let base: DiffBase;
      if (res.not_in_ref) {
        base = { loading: false, content: '', error: null };
      } else if (res.is_binary || res.truncated || typeof res.content !== 'string') {
        base = { loading: false, content: '', error: 'unsupported' };
      } else {
        base = { loading: false, content: res.content, error: null };
      }
      if (settled?.content === base.content && settled.error === base.error) return;
      this.setBase(path, key, base);
    } catch (err) {
      if (!settled) this.setBase(path, key, { loading: false, content: '', error: errorCode(err) });
    }
  };

  // ── Editing ──────────────────────────────────────────────────────────────

  /** Returns whether the buffer now holds unsaved edits. */
  updateDraft(path: string, content: string): boolean {
    const buffer = this.snap.buffers.get(path);
    if (!buffer || !buffer.editing) return false;
    const dirty = content !== (buffer.result?.content ?? '');
    if (buffer.draft !== content || buffer.dirty !== dirty) {
      this.patchBuffer(path, { draft: content, dirty });
    }
    if (dirty) this.syncStoredDraftSoon(path);
    else this.syncStoredDraft(path);
    if (this.env.autosaveEnabled()) {
      this.clearAutosaveTimer(path);
      this.autosaveTimers.set(
        path,
        setTimeout(() => {
          this.autosaveTimers.delete(path);
          void this.save(path);
        }, AUTOSAVE_MS),
      );
    }
    return dirty;
  }

  /** Write the draft. Nothing to write without unsaved edits, unless forced
   *  (the banner's Overwrite). One save in flight per path, at most one
   *  queued behind it. */
  save = async (path: string, opts?: { force?: boolean }): Promise<void> => {
    const force = opts?.force ?? false;
    const buffer = this.snap.buffers.get(path);
    if (!buffer || !buffer.editing || buffer.draft == null) return;
    if (!force && !buffer.dirty) return;
    if (this.savingPaths.has(path)) {
      this.resavePaths.add(path);
      return;
    }
    this.savingPaths.add(path);
    this.clearAutosaveTimer(path);
    const sent = buffer.draft;
    this.patchBuffer(path, { saving: true, saveError: null });
    try {
      const res = await this.rpc.writeFile(path, sent, buffer.baseHash, force);
      if (isWriteConflict(res)) {
        this.patchBuffer(path, { saving: false, externalChange: true });
        return;
      }
      const current = this.snap.buffers.get(path);
      if (current) {
        this.patchBuffer(path, {
          result: current.result
            ? { ...current.result, content: sent, size: res.size, content_hash: res.content_hash }
            : current.result,
          baseHash: res.content_hash,
          saving: false,
          saveError: null,
          externalChange: false,
          // Keystrokes may have landed while the write was in flight.
          dirty: current.draft !== sent,
        });
        this.syncStoredDraft(path);
      }
      for (const listener of this.saveListeners) listener();
    } catch (err) {
      this.patchBuffer(path, { saving: false, saveError: errorCode(err) });
    } finally {
      this.savingPaths.delete(path);
      if (this.resavePaths.has(path)) {
        this.resavePaths.delete(path);
        void this.save(path, { force });
      } else {
        this.dropIfUnused(path);
      }
    }
  };

  /** Throw away the unsaved edit: the buffer goes back to the file as last
   *  read or saved, and this device forgets the draft. A buffer nobody holds
   *  goes with it. */
  discardDraft(path: string): void {
    const buffer = this.snap.buffers.get(path);
    this.clearAutosaveTimer(path);
    if (buffer?.editing && buffer.result) {
      this.patchBuffer(path, {
        draft: buffer.result.content,
        dirty: false,
        baseHash: buffer.result.content_hash ?? null,
        externalChange: false,
        saveError: null,
      });
    }
    this.syncStoredDraft(path);
    this.dropIfUnused(path);
  }

  // ── Drafts on this device ─────────────────────────────────────────────────

  private syncStoredDraftSoon(path: string): void {
    if (this.draftTimers.has(path)) return;
    this.draftTimers.set(
      path,
      setTimeout(() => {
        this.draftTimers.delete(path);
        this.syncStoredDraft(path);
      }, DRAFT_PERSIST_MS),
    );
  }

  private syncStoredDraft(path: string): void {
    const timer = this.draftTimers.get(path);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.draftTimers.delete(path);
    }
    const buffer = this.snap.buffers.get(path);
    if (buffer?.editing && buffer.dirty && buffer.draft != null) {
      this.env.drafts.write(path, { draft: buffer.draft, baseHash: buffer.baseHash });
    } else {
      this.env.drafts.remove(path);
    }
  }

  private flushDrafts(): void {
    for (const path of [...this.draftTimers.keys()]) this.syncStoredDraft(path);
  }

  private clearAutosaveTimer(path: string): void {
    const timer = this.autosaveTimers.get(path);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.autosaveTimers.delete(path);
    }
  }

  private clearBookkeeping(path: string): void {
    this.clearAutosaveTimer(path);
    const draftTimer = this.draftTimers.get(path);
    if (draftTimer !== undefined) clearTimeout(draftTimer);
    this.draftTimers.delete(path);
    this.savingPaths.delete(path);
    this.resavePaths.delete(path);
  }

  // ── Freshness poll ───────────────────────────────────────────────────────

  private startPolling(): void {
    if (this.pollTimer !== null) return;
    this.pollTimer = setInterval(() => void this.poll(), POLL_MS);
    // Back on the page: drop any hold and look right away, so a file the agent
    // rewrote meanwhile refreshes now, not after the rest of a backoff.
    this.offVisible = this.env.onPageVisible(() => {
      this.pollBackoff.reset();
      void this.poll();
    });
  }

  private stopPolling(): void {
    if (this.pollTimer !== null) clearInterval(this.pollTimer);
    this.pollTimer = null;
    this.offVisible?.();
    this.offVisible = null;
  }

  /**
   * Look for on-disk changes to the files that care: every editable buffer,
   * plus whatever is on screen. A clean buffer takes the new content; one with
   * unsaved edits gets the "changed on disk" banner. Skipped while the page is
   * hidden, while a round is in flight, and while the backoff holds it off
   * after the daemon proved unreachable (stat-poll.ts).
   */
  async poll(): Promise<void> {
    if (this.env.pageHidden()) return;
    if (this.pollInFlight || this.pollBackoff.paused()) return;
    this.pollInFlight = true;
    try {
      for (const buffer of this.snap.buffers.values()) {
        if (buffer.baseHash == null || buffer.loading || buffer.saving) continue;
        if (!buffer.editing && !this.shown.has(buffer.path)) continue;
        let stat: StatFileResult;
        try {
          stat = await this.rpc.statFile(buffer.path);
        } catch (err) {
          if (isDaemonUnreachable(errorCode(err))) {
            this.pollBackoff.fail();
            return; // the other files live on the same daemon
          }
          continue; // deleted / unreadable: retry next round
        }
        this.pollBackoff.reset();
        const current = this.snap.buffers.get(buffer.path);
        if (!current || stat.content_hash === current.baseHash) continue;
        if (current.editing && current.dirty) {
          this.patchBuffer(buffer.path, { externalChange: true });
        } else {
          void this.takeDiskContent(buffer.path);
        }
      }
    } finally {
      this.pollInFlight = false;
    }
  }
}

// ── Preferences shared by every workspace ──────────────────────────────────

/** localStorage key for the autosave preference (default off). */
const AUTOSAVE_KEY = 'vicoa:files:autosave';
/** localStorage key for which revision a fresh diff compares against:
 *  `'HEAD'` (default) or the staged `'index'`. */
const DIFF_BASE_REF_KEY = 'vicoa:files:diff-base-ref';

function storage(): Storage | null {
  return typeof window === 'undefined' ? null : window.localStorage;
}

export function readAutosavePref(): boolean {
  return storage()?.getItem(AUTOSAVE_KEY) === '1';
}

export function writeAutosavePref(on: boolean): void {
  storage()?.setItem(AUTOSAVE_KEY, on ? '1' : '0');
}

export function readDiffBaseRefPref(): DiffBaseRef {
  return storage()?.getItem(DIFF_BASE_REF_KEY) === 'index' ? 'index' : 'HEAD';
}

export function writeDiffBaseRefPref(ref: DiffBaseRef): void {
  storage()?.setItem(DIFF_BASE_REF_KEY, ref);
}

// ── Unsaved drafts in localStorage ─────────────────────────────────────────

const DRAFT_KEY_PREFIX = 'vicoa.file-draft.';

const savedDraftSchema = z.object({ draft: z.string(), baseHash: z.string().nullable() });

/** One workspace's unsaved edits in localStorage, one key per file. */
export function localDrafts(
  machineId: string,
  cwd: string,
  getStorage: () => Storage | null = storage,
): DraftStorage {
  const key = (path: string) => DRAFT_KEY_PREFIX + JSON.stringify([machineId, cwd, path]);
  return {
    read: (path) => {
      const raw = getStorage()?.getItem(key(path));
      if (!raw) return null;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return null; // Not ours to read: treated as no draft.
      }
      const result = savedDraftSchema.safeParse(parsed);
      return result.success ? result.data : null;
    },
    write: (path, stored) => {
      try {
        getStorage()?.setItem(key(path), JSON.stringify(stored));
      } catch {
        // Storage full or blocked: the edit still lives in memory for this run.
      }
    },
    remove: (path) => getStorage()?.removeItem(key(path)),
  };
}

// ── One store per workspace ─────────────────────────────────────────────────

const browserEnv: Omit<WorkspaceFilesEnv, 'drafts'> = {
  pageHidden: () => typeof document !== 'undefined' && document.hidden,
  onPageVisible: (fn) => {
    if (typeof document === 'undefined') return () => {};
    const onChange = () => {
      if (!document.hidden) fn();
    };
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  },
  onPageHide: (fn) => {
    if (typeof window === 'undefined') return () => {};
    window.addEventListener('pagehide', fn);
    return () => window.removeEventListener('pagehide', fn);
  },
  autosaveEnabled: readAutosavePref,
};

const stores = new Map<string, WorkspaceFiles>();

/** The files store for `cwd` on `machineId`: one per workspace for the life of
 *  the page, so every surface showing that workspace shares it. */
export function getWorkspaceFiles(machineId: string, cwd: string): WorkspaceFiles {
  const key = `${machineId}\u0000${cwd}`;
  let store = stores.get(key);
  if (!store) {
    store = new WorkspaceFiles(
      {
        listFiles: (path) => rpcListFiles(machineId, cwd, path),
        readFile: (path) => rpcReadFile(machineId, cwd, path),
        statFile: (path) => rpcStatFile(machineId, cwd, path),
        writeFile: (path, content, baseHash, force) =>
          rpcWriteFile(machineId, cwd, path, content, baseHash, force),
        gitShowFile: (path, ref, repo) =>
          rpcGitShowFile(machineId, repo ? submoduleCwd(cwd, repo) : cwd, path, ref),
      },
      { ...browserEnv, drafts: localDrafts(machineId, cwd) },
    );
    stores.set(key, store);
  }
  return store;
}

// ── A buffer as one surface shows it ────────────────────────────────────────

/** How one surface shows an open file: the parts of a tab that aren't the
 *  workspace's to share. */
export interface FileView {
  path: string;
  viewMode: 'edit' | 'diff';
  /** Which revision the diff compares against; null until the view first
   *  shows a diff (it then adopts the remembered HEAD-vs-staged choice). */
  baseRef: FileBaseRef | null;
  repo?: string;
  preview: boolean;
  scrollLine?: number;
  scrollOffset?: number;
}

/** The viewer's state for `view`, from the workspace's buffer and baselines.
 *  A path whose buffer isn't there yet reads as loading. */
export function fileViewState(
  view: FileView,
  buffers: ReadonlyMap<string, FileBuffer>,
  bases: ReadonlyMap<string, DiffBase>,
): OpenFile {
  const buffer = buffers.get(view.path) ?? loadingBuffer(view.path);
  const ref = view.baseRef ?? 'HEAD';
  return {
    path: view.path,
    loading: buffer.loading,
    result: buffer.result,
    error: buffer.error,
    viewMode: view.viewMode,
    base: view.baseRef === null ? null : (bases.get(baseKey(view.path, ref, view.repo)) ?? null),
    baseRef: ref,
    preview: view.preview,
    editing: buffer.editing,
    draft: buffer.draft,
    dirty: buffer.dirty,
    saving: buffer.saving,
    saveError: buffer.saveError,
    baseHash: buffer.baseHash,
    externalChange: buffer.externalChange,
    scrollLine: view.scrollLine,
    scrollOffset: view.scrollOffset,
  };
}
