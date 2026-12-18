/**
 * Runs the latest save per key: the first one soon, since a page may close at
 * any moment and takes a pending save with it, later ones spaced out.
 */
export class SaveQueue {
  private pending = new Map<string, { timer: ReturnType<typeof setTimeout>; save: () => void }>();
  private lastRunAt = new Map<string, number>();

  constructor(
    private readonly firstDelayMs: number,
    private readonly intervalMs: number,
  ) {}

  /** A save already waiting under `key` keeps its time and takes the new work. */
  schedule(key: string, save: () => void): void {
    const waiting = this.pending.get(key);
    if (waiting) {
      waiting.save = save;
      return;
    }
    const sinceLast = Date.now() - (this.lastRunAt.get(key) ?? -Infinity);
    const delay = Math.max(this.firstDelayMs, this.intervalMs - sinceLast);
    const timer = setTimeout(() => this.run(key), delay);
    this.pending.set(key, { timer, save });
  }

  flush(): void {
    for (const key of [...this.pending.keys()]) this.run(key);
  }

  cancel(): void {
    for (const { timer } of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
    this.lastRunAt.clear();
  }

  private run(key: string): void {
    const waiting = this.pending.get(key);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    this.pending.delete(key);
    this.lastRunAt.set(key, Date.now());
    waiting.save();
  }
}
