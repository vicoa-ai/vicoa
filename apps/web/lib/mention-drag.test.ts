import { describe, expect, it } from 'vitest';
import { spacedMention } from './mention-drag';

describe('spacedMention', () => {
  it('stands apart from the words either side', () => {
    expect(spacedMention('@a.ts', 'look at', 'now')).toBe(' @a.ts ');
  });

  it('adds no space where there is one already, or nothing before', () => {
    expect(spacedMention('@a.ts', 'look at ', ' now')).toBe('@a.ts');
    expect(spacedMention('@a.ts', '', '')).toBe('@a.ts ');
  });
});
