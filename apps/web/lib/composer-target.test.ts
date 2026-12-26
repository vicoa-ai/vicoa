import { afterEach, describe, expect, test, vi } from 'vitest';
import { currentComposer, mentionInComposer, onComposersChange, registerComposer } from './composer-target';

const cleanups: Array<() => void> = [];
function composer(inUse: boolean) {
  const addMention = vi.fn();
  const remove = registerComposer({
    inUse,
    addMention,
    addFiles: () => {},
    addAnnotation: () => null,
    commentAnnotation: () => {},
    sendsComments: true,
  });
  cleanups.push(remove);
  return { addMention, remove };
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

describe('mentionInComposer', () => {
  test('says so when no composer can take it', () => {
    expect(mentionInComposer('@a.ts')).toBe(false);
  });

  test('goes to the composer in use, not the newest', () => {
    const used = composer(true);
    const other = composer(false);
    expect(mentionInComposer('@a.ts')).toBe(true);
    expect(used.addMention).toHaveBeenCalledWith('@a.ts');
    expect(other.addMention).not.toHaveBeenCalled();
  });

  test('with none in use, goes to the one that came on screen last', () => {
    const first = composer(false);
    const last = composer(false);
    mentionInComposer('@a.ts');
    expect(last.addMention).toHaveBeenCalledOnce();
    expect(first.addMention).not.toHaveBeenCalled();
  });

  test('a composer that left the screen gets nothing', () => {
    const gone = composer(true);
    gone.remove();
    expect(mentionInComposer('@a.ts')).toBe(false);
    expect(gone.addMention).not.toHaveBeenCalled();
  });
});

test('tells its listeners when the current composer may have changed', () => {
  const seen: boolean[] = [];
  const stop = onComposersChange(() => seen.push(currentComposer() !== null));
  const only = composer(false);
  only.remove();
  stop();
  composer(false);
  expect(seen).toEqual([true, false]);
});
