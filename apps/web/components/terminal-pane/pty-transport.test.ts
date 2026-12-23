import { describe, test, expect, vi } from 'vitest';
import { createRpcPtyTransport, type PtyRpc } from './pty-transport';

// Most tests exercise ordering/lifecycle, not leasing — construct with
// heartbeating off so they neither send `lease_secs` nor leave a live timer.
const noHeartbeat = { heartbeatIntervalMs: 0 } as const;

type Call = { method: string; params: Record<string, unknown> };

/** Fake PtyRpc that records calls and lets tests drive push frames.
 *  `orderedInput: false` simulates a daemon that predates the ordered-input
 *  path — its pty-spawn omits the `ordered_input` flag, so the transport keeps
 *  the awaited (non-pipelined) write path. */
function fakeRpc(opts?: {
  spawnDelay?: boolean;
  orderedInput?: boolean;
  // Simulate a daemon that no longer holds the pty: pty-heartbeat replies with
  // an empty `renewed`, the signal the transport uses to recover a reaped pane.
  reapOnHeartbeat?: boolean;
  attachReply?: Record<string, unknown>;
  attachDelay?: boolean;
  // A daemon restarted under a live pane: it renews the lease but no longer
  // passes the pty's output on.
  notFollowing?: boolean;
  resumeReply?: Record<string, unknown>;
}) {
  const calls: Call[] = []; // every request in order (awaited callRpc + fire-and-forget sendRpc)
  const sent: Call[] = []; // fire-and-forget sends only (pty-write / pty-resize)
  let outputCb: ((ptyId: string, dataBase64: string, offset: number | null) => void) | null =
    null;
  let exitCb: ((ptyId: string, exitCode: number | null) => void) | null = null;
  let resolveSpawn: (() => void) | null = null;
  let resolveAttach: (() => void) | null = null;
  let resolveResume: (() => void) | null = null;
  let reconnectCb: (() => void) | null = null;

  const rpc: PtyRpc = {
    async callRpc(method, params) {
      calls.push({ method, params });
      if (method === 'pty-spawn') {
        if (opts?.spawnDelay) {
          await new Promise<void>((resolve) => {
            resolveSpawn = resolve;
          });
        }
        return opts?.orderedInput === false
          ? { pty_id: 'pty-1' } // old daemon: no ordered_input flag
          : { pty_id: 'pty-1', ordered_input: true, attachable: true };
      }
      if (method === 'pty-attach' && params.since !== undefined) {
        await new Promise<void>((resolve) => {
          resolveResume = resolve;
        });
        return opts?.resumeReply ?? {};
      }
      if (method === 'pty-attach') {
        if (opts?.attachDelay) {
          await new Promise<void>((resolve) => {
            resolveAttach = resolve;
          });
        }
        return opts?.attachReply ?? { error: 'unknown pty_id: pty-9' };
      }
      if (method === 'pty-heartbeat') {
        // Real daemons echo the ids they still hold; an empty list means ours
        // was reaped/gone. Absent `renewed` (the default) models a legacy
        // daemon and must be treated as alive.
        if (opts?.notFollowing) {
          return { renewed: params.pty_ids, following: [] };
        }
        return opts?.reapOnHeartbeat ? { renewed: [] } : { renewed: ['pty-1'] };
      }
      return {};
    },
    sendRpc(method, params) {
      calls.push({ method, params });
      sent.push({ method, params });
    },
    onPtyOutput(cb) {
      outputCb = cb;
      return () => {
        outputCb = null;
      };
    },
    onPtyExit(cb) {
      exitCb = cb;
      return () => {
        exitCb = null;
      };
    },
    onReconnect(cb) {
      reconnectCb = cb;
      return () => {
        reconnectCb = null;
      };
    },
  };
  return {
    rpc,
    calls,
    sent,
    pushOutput: (id: string, b64: string, offset: number | null = null) =>
      outputCb?.(id, b64, offset),
    pushExit: (id: string, code: number | null) => exitCb?.(id, code),
    releaseSpawn: () => resolveSpawn?.(),
    releaseAttach: () => resolveAttach?.(),
    releaseResume: () => resolveResume?.(),
    reconnect: () => reconnectCb?.(),
    isSubscribed: () => outputCb !== null,
  };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const b64 = (text: string) => btoa(text);
const text = (chunks: Uint8Array[]) => chunks.map((c) => new TextDecoder().decode(c)).join('');

/** A pty-attach reply: `data` is the replay, ending at `offset`. */
const snapshot = (data: string, offset: number, extra: Record<string, unknown> = {}) => ({
  pty_id: 'pty-9',
  data: b64(data),
  offset,
  cols: 100,
  rows: 30,
  alt_screen: false,
  ordered_input: true,
  ...extra,
});

describe('createRpcPtyTransport', () => {
  test('spawn sends the wire params and exposes ptyId', async () => {
    const f = fakeRpc();
    const t = createRpcPtyTransport(f.rpc, noHeartbeat);
    const id = await t.spawn({ cwd: '/repo', cols: 120, rows: 32 });
    expect(id).toBe('pty-1');
    expect(t.ptyId).toBe('pty-1');
    expect(f.calls[0]).toEqual({
      method: 'pty-spawn',
      params: { cwd: '/repo', cols: 120, rows: 32 },
    });
  });

  test('writes issued before spawn resolves flush after it, in order', async () => {
    const f = fakeRpc({ spawnDelay: true });
    const t = createRpcPtyTransport(f.rpc, noHeartbeat);
    const spawned = t.spawn({ cwd: '/repo', cols: 80, rows: 24 });
    t.write('a');
    t.write('b');
    await flush();
    expect(f.calls.map((c) => c.method)).toEqual(['pty-spawn']);
    f.releaseSpawn();
    await spawned;
    await flush();
    expect(f.calls.map((c) => c.method)).toEqual(['pty-spawn', 'pty-write', 'pty-write']);
    // 'a' then 'b', utf-8 -> base64, addressed to our pty.
    expect(f.calls[1].params).toEqual({ pty_id: 'pty-1', data: 'YQ==' });
    expect(f.calls[2].params).toEqual({ pty_id: 'pty-1', data: 'Yg==' });
  });

  test('input is fire-and-forget (write/resize sent, not awaited); spawn/kill stay awaited', async () => {
    // The whole point of the latency fix: keystrokes ride sendRpc, so the next
    // one isn't gated on the prior one's relay round-trip. spawn/kill still use
    // the awaited request/response RPC.
    const f = fakeRpc();
    const t = createRpcPtyTransport(f.rpc, noHeartbeat);
    await t.spawn({ cwd: '/repo', cols: 80, rows: 24 });
    t.write('a');
    t.write('b');
    t.resize(100, 40);
    await flush();
    expect(f.sent.map((c) => c.method)).toEqual(['pty-write', 'pty-write', 'pty-resize']);
    // 'a' then 'b' preserved on the fire-and-forget path.
    expect(f.sent[0].params).toEqual({ pty_id: 'pty-1', data: 'YQ==' });
    expect(f.sent[1].params).toEqual({ pty_id: 'pty-1', data: 'Yg==' });
    await t.kill();
    // spawn and kill never take the fire-and-forget path.
    expect(f.sent.some((c) => c.method === 'pty-spawn' || c.method === 'pty-kill')).toBe(false);
  });

  test('old daemon (no ordered_input): input falls back to the awaited path', async () => {
    // Safety gate: against a daemon that predates the ordered pty-input worker,
    // pipelining could reorder keystrokes across its parallel RPC pool. Without
    // the spawn flag, writes/resizes stay on the awaited (one-in-flight) path.
    const f = fakeRpc({ orderedInput: false });
    const t = createRpcPtyTransport(f.rpc, noHeartbeat);
    await t.spawn({ cwd: '/repo', cols: 80, rows: 24 });
    t.write('a');
    t.resize(100, 40);
    await flush();
    expect(f.sent).toEqual([]); // nothing rode the fire-and-forget path
    expect(f.calls.map((c) => c.method)).toEqual(['pty-spawn', 'pty-write', 'pty-resize']);
  });

  test('output racing ahead of the spawn result is buffered then delivered', async () => {
    const f = fakeRpc({ spawnDelay: true });
    const t = createRpcPtyTransport(f.rpc, noHeartbeat);
    const chunks: string[] = [];
    t.onData((bytes) => chunks.push(new TextDecoder().decode(bytes)));
    const spawned = t.spawn({ cwd: '/repo', cols: 80, rows: 24 });
    await flush();
    f.pushOutput('pty-1', Buffer.from('early', 'utf-8').toString('base64'));
    f.pushOutput('someone-elses-pty', Buffer.from('noise', 'utf-8').toString('base64'));
    f.releaseSpawn();
    await spawned;
    f.pushOutput('pty-1', Buffer.from(' late', 'utf-8').toString('base64'));
    expect(chunks).toEqual(['early', ' late']);
  });

  test('exit marks the transport dead: listeners fire, writes drop', async () => {
    const f = fakeRpc();
    const t = createRpcPtyTransport(f.rpc, noHeartbeat);
    await t.spawn({ cwd: '/repo', cols: 80, rows: 24 });
    const exits: Array<number | null> = [];
    t.onExit((code) => exits.push(code));
    f.pushExit('pty-1', 137);
    expect(exits).toEqual([137]);
    t.write('into the void');
    t.resize(100, 40);
    await flush();
    expect(f.calls.map((c) => c.method)).toEqual(['pty-spawn']);
  });

  test('kill sends pty-kill after pending writes, unsubscribes, and is idempotent', async () => {
    const f = fakeRpc();
    const t = createRpcPtyTransport(f.rpc, noHeartbeat);
    await t.spawn({ cwd: '/repo', cols: 80, rows: 24 });
    t.write('bye');
    await t.kill();
    await t.kill();
    expect(f.calls.map((c) => c.method)).toEqual(['pty-spawn', 'pty-write', 'pty-kill']);
    expect(f.isSubscribed()).toBe(false);
    await expect(t.spawn({ cwd: '/repo', cols: 80, rows: 24 })).rejects.toThrow(/closed/);
  });

  test('kill during an in-flight spawn still reaps the pty once it resolves', async () => {
    // React StrictMode (dev) mounts → unmounts → mounts: the unmount kills
    // while the first spawn's rpc is still in flight, so the id isn't known
    // yet. The kill must ride the send chain and reap the pty after spawn
    // resolves — otherwise it leaks on the daemon.
    const f = fakeRpc({ spawnDelay: true });
    const t = createRpcPtyTransport(f.rpc, noHeartbeat);
    const spawnPromise = t.spawn({ cwd: '/repo', cols: 80, rows: 24 });
    const killPromise = t.kill(); // before the id is known
    f.releaseSpawn(); // pty-spawn now returns { pty_id: 'pty-1' }
    await spawnPromise.catch(() => undefined);
    await killPromise;
    expect(f.calls.map((c) => c.method)).toEqual(['pty-spawn', 'pty-kill']);
  });

  test('spawn is callable again after exit (restart path)', async () => {
    const f = fakeRpc();
    const t = createRpcPtyTransport(f.rpc, noHeartbeat);
    await t.spawn({ cwd: '/repo', cols: 80, rows: 24 });
    f.pushExit('pty-1', 0);
    await expect(t.spawn({ cwd: '/repo', cols: 80, rows: 24 })).resolves.toBe('pty-1');
    expect(f.calls.filter((c) => c.method === 'pty-spawn')).toHaveLength(2);
  });
});

describe('lease heartbeat', () => {
  const beats = (calls: Call[]) => calls.filter((c) => c.method === 'pty-heartbeat');

  test('spawn opts into a lease and then renews it on the interval', async () => {
    vi.useFakeTimers();
    try {
      const f = fakeRpc();
      const t = createRpcPtyTransport(f.rpc, { heartbeatIntervalMs: 1000 });
      await t.spawn({ cwd: '/repo', cols: 80, rows: 24 });
      // The spawn itself carries the lease opt-in, and nothing renews yet.
      expect(f.calls[0]).toMatchObject({
        method: 'pty-spawn',
        params: { cwd: '/repo', lease_secs: 300 },
      });
      expect(beats(f.calls)).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(2000);
      expect(beats(f.calls)).toHaveLength(2);
      expect(beats(f.calls)[0].params).toEqual({ pty_ids: ['pty-1'], lease_secs: 300 });
      await t.kill();
    } finally {
      vi.useRealTimers();
    }
  });

  test('kill stops the heartbeat', async () => {
    vi.useFakeTimers();
    try {
      const f = fakeRpc();
      const t = createRpcPtyTransport(f.rpc, { heartbeatIntervalMs: 1000 });
      await t.spawn({ cwd: '/repo', cols: 80, rows: 24 });
      await vi.advanceTimersByTimeAsync(1000);
      await t.kill();
      const before = beats(f.calls).length;
      await vi.advanceTimersByTimeAsync(5000);
      expect(beats(f.calls).length).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  test('exit stops the heartbeat (an exited pty is never renewed)', async () => {
    vi.useFakeTimers();
    try {
      const f = fakeRpc();
      const t = createRpcPtyTransport(f.rpc, { heartbeatIntervalMs: 1000 });
      await t.spawn({ cwd: '/repo', cols: 80, rows: 24 });
      f.pushExit('pty-1', 0);
      await vi.advanceTimersByTimeAsync(5000);
      expect(beats(f.calls)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a heartbeat reply missing our pty surfaces an exit (reaped-pane recovery)', async () => {
    vi.useFakeTimers();
    try {
      const f = fakeRpc({ reapOnHeartbeat: true });
      const t = createRpcPtyTransport(f.rpc, { heartbeatIntervalMs: 1000 });
      await t.spawn({ cwd: '/repo', cols: 80, rows: 24 });
      const exits: Array<number | null> = [];
      t.onExit((code) => exits.push(code));
      // The daemon's reply omits our id → it has reaped/lost the pty. The
      // transport must stop looking alive rather than freeze silently.
      await vi.advanceTimersByTimeAsync(1000);
      expect(exits).toEqual([null]);
      // Now dead: input drops and the heartbeat stops renewing.
      const beatsAtExit = beats(f.calls).length;
      t.write('into the void');
      await vi.advanceTimersByTimeAsync(5000);
      expect(f.sent).toEqual([]);
      expect(beats(f.calls).length).toBe(beatsAtExit);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a heartbeat reply still holding our pty does not surface an exit', async () => {
    vi.useFakeTimers();
    try {
      const f = fakeRpc(); // default: renewed echoes ['pty-1']
      const t = createRpcPtyTransport(f.rpc, { heartbeatIntervalMs: 1000 });
      await t.spawn({ cwd: '/repo', cols: 80, rows: 24 });
      const exits: Array<number | null> = [];
      t.onExit((code) => exits.push(code));
      await vi.advanceTimersByTimeAsync(3000);
      expect(beats(f.calls).length).toBeGreaterThan(0);
      expect(exits).toEqual([]);
      await t.kill();
    } finally {
      vi.useRealTimers();
    }
  });

  test('heartbeatIntervalMs: 0 disables leasing entirely', async () => {
    const f = fakeRpc();
    const t = createRpcPtyTransport(f.rpc, { heartbeatIntervalMs: 0 });
    await t.spawn({ cwd: '/repo', cols: 80, rows: 24 });
    expect(f.calls[0].params).not.toHaveProperty('lease_secs');
    await t.kill();
  });
});

describe('attach', () => {
  test('replays the snapshot, then follows the pty', async () => {
    const f = fakeRpc({ attachReply: snapshot('$ ls\r\n', 6, { alt_screen: true }) });
    const t = createRpcPtyTransport(f.rpc, noHeartbeat);
    const out: Uint8Array[] = [];
    t.onData((bytes) => out.push(bytes));
    const result = await t.attach('pty-9');
    expect(result).toEqual({ cols: 100, rows: 30, altScreen: true });
    expect(f.calls[0]).toEqual({ method: 'pty-attach', params: { pty_id: 'pty-9' } });
    expect(t.ptyId).toBe('pty-9');
    expect(t.attachable).toBe(true);
    f.pushOutput('pty-9', b64('a.txt'), 6);
    t.write('x');
    await flush();
    expect(text(out)).toBe('$ ls\r\na.txt');
    expect(f.sent[0]).toEqual({ method: 'pty-write', params: { pty_id: 'pty-9', data: 'eA==' } });
  });

  test('drops output the snapshot already showed', async () => {
    const f = fakeRpc({ attachReply: snapshot('hello world', 11), attachDelay: true });
    const t = createRpcPtyTransport(f.rpc, noHeartbeat);
    const out: Uint8Array[] = [];
    t.onData((bytes) => out.push(bytes));
    const attached = t.attach('pty-9');
    // In flight while the daemon took the snapshot: fully covered, then
    // straddling its end.
    f.pushOutput('pty-9', b64('hello '), 0);
    f.pushOutput('pty-9', b64('world!'), 6);
    f.releaseAttach();
    await attached;
    f.pushOutput('pty-9', b64('?'), 12);
    expect(text(out)).toBe('hello world!?');
  });

  test('a pty the daemon no longer runs rejects, and the transport can still spawn', async () => {
    const f = fakeRpc();
    const t = createRpcPtyTransport(f.rpc, noHeartbeat);
    await expect(t.attach('pty-9')).rejects.toThrow('unknown pty_id');
    expect(t.ptyId).toBeNull();
    await expect(t.spawn({ cwd: '/repo', cols: 80, rows: 24 })).resolves.toBe('pty-1');
  });

  test('release lets the pty go without killing it', async () => {
    const f = fakeRpc({ attachReply: snapshot('', 0) });
    const t = createRpcPtyTransport(f.rpc, noHeartbeat);
    await t.attach('pty-9');
    t.release();
    await t.kill();
    expect(f.calls.map((c) => c.method)).toEqual(['pty-attach']);
    expect(f.isSubscribed()).toBe(false);
  });

  test('released while in flight, it never starts renewing the lease', async () => {
    vi.useFakeTimers();
    try {
      const f = fakeRpc({ attachReply: snapshot('', 0), attachDelay: true });
      const t = createRpcPtyTransport(f.rpc, { heartbeatIntervalMs: 1000 });
      const attached = t.attach('pty-9');
      t.release();
      f.releaseAttach();
      await attached;
      await vi.advanceTimersByTimeAsync(3000);
      expect(f.calls.filter((c) => c.method === 'pty-heartbeat')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('attachable', () => {
  test('follows the spawn reply', async () => {
    const current = createRpcPtyTransport(fakeRpc().rpc, noHeartbeat);
    await current.spawn({ cwd: '/repo', cols: 80, rows: 24 });
    expect(current.attachable).toBe(true);
    const old = createRpcPtyTransport(fakeRpc({ orderedInput: false }).rpc, noHeartbeat);
    await old.spawn({ cwd: '/repo', cols: 80, rows: 24 });
    expect(old.attachable).toBe(false);
  });
});

describe('resume after a daemon restart', () => {
  test('picks up from the shown offset, holding live frames until the gap is filled', async () => {
    vi.useFakeTimers();
    try {
      const f = fakeRpc({
        attachReply: snapshot('abc', 3),
        notFollowing: true,
        resumeReply: { pty_id: 'pty-9', data: b64('def'), start: 3, offset: 6 },
      });
      const t = createRpcPtyTransport(f.rpc, { heartbeatIntervalMs: 1000 });
      const out: Uint8Array[] = [];
      t.onData((bytes) => out.push(bytes));
      await t.attach('pty-9');
      // A dropped socket asks right away instead of waiting for the interval.
      f.reconnect();
      await vi.advanceTimersByTimeAsync(0);
      const resumes = f.calls.filter((c) => c.method === 'pty-attach' && 'since' in c.params);
      expect(resumes).toHaveLength(1);
      expect(resumes[0].params).toEqual({ pty_id: 'pty-9', since: 3, lease_secs: 300 });
      // Live output the new daemon passes on before the reply lands.
      f.pushOutput('pty-9', b64('efg'), 4);
      expect(text(out)).toBe('abc');
      f.releaseResume();
      await vi.advanceTimersByTimeAsync(0);
      expect(text(out)).toBe('abcdefg');
      await t.kill();
    } finally {
      vi.useRealTimers();
    }
  });

  test('one resume at a time', async () => {
    vi.useFakeTimers();
    try {
      const f = fakeRpc({ attachReply: snapshot('abc', 3), notFollowing: true });
      const t = createRpcPtyTransport(f.rpc, { heartbeatIntervalMs: 1000 });
      await t.attach('pty-9');
      await vi.advanceTimersByTimeAsync(3000);
      const resumes = f.calls.filter((c) => c.method === 'pty-attach' && 'since' in c.params);
      expect(resumes).toHaveLength(1);
      f.releaseResume();
      await t.kill();
    } finally {
      vi.useRealTimers();
    }
  });
});
