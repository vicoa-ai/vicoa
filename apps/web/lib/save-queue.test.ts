import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SaveQueue } from './save-queue';

describe('SaveQueue', () => {
  let queue: SaveQueue;
  beforeEach(() => {
    vi.useFakeTimers();
    queue = new SaveQueue(1000, 10_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs the latest save once, at the time the first one set', () => {
    const first = vi.fn();
    const second = vi.fn();
    queue.schedule('a', first);
    vi.advanceTimersByTime(900);
    queue.schedule('a', second);
    vi.advanceTimersByTime(100);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
  });

  it('spaces later saves of a key, and only of that key', () => {
    const save = vi.fn();
    const other = vi.fn();
    queue.schedule('a', save);
    vi.advanceTimersByTime(1000);
    queue.schedule('a', save);
    queue.schedule('b', other);
    vi.advanceTimersByTime(9999);
    expect(save).toHaveBeenCalledOnce();
    expect(other).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('flushes what is waiting, and only once', () => {
    const save = vi.fn();
    queue.schedule('a', save);
    queue.flush();
    vi.advanceTimersByTime(20_000);
    expect(save).toHaveBeenCalledOnce();
  });

  it('cancels what is waiting', () => {
    const save = vi.fn();
    queue.schedule('a', save);
    queue.cancel();
    queue.flush();
    vi.advanceTimersByTime(20_000);
    expect(save).not.toHaveBeenCalled();
  });
});
