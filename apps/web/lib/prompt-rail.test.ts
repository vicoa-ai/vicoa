import { describe, expect, it } from 'vitest';
import {
  currentTurn,
  isTurnInView,
  railFraction,
  railHeight,
  railMarkCount,
  railMarkOf,
  railPromptAt,
} from './prompt-rail';

describe('railHeight', () => {
  it('spaces marks 8px apart while there is room', () => {
    expect(railHeight(2, 800)).toBe(8);
    expect(railHeight(11, 800)).toBe(80);
  });

  it('keeps clear of the transcript edges for the preview', () => {
    expect(railHeight(200, 600)).toBe(456);
  });

  it('never shrinks below 64px in a short window', () => {
    expect(railHeight(200, 100)).toBe(64);
  });
});

describe('railMarkCount and railMarkOf', () => {
  it('draws one mark per prompt when they fit', () => {
    expect(railMarkCount(10, 72)).toBe(10);
    expect(railMarkOf(7, 10, 10)).toBe(7);
  });

  it('lets neighbours share a mark when the rail is crowded', () => {
    const marks = railMarkCount(100, 100);
    expect(marks).toBe(21);
    expect(railMarkOf(0, 100, marks)).toBe(0);
    expect(railMarkOf(99, 100, marks)).toBe(20);
    expect(railMarkOf(50, 100, marks)).toBe(10);
  });
});

describe('railFraction', () => {
  it('runs from the top to the bottom of the rail', () => {
    expect(railFraction(0, 5)).toBe(0);
    expect(railFraction(2, 5)).toBe(0.5);
    expect(railFraction(4, 5)).toBe(1);
    expect(railFraction(0, 1)).toBe(0);
  });
});

describe('railPromptAt', () => {
  it('picks the nearest prompt, clamping past either end', () => {
    expect(railPromptAt(0, 80, 11)).toBe(0);
    expect(railPromptAt(43, 80, 11)).toBe(5);
    expect(railPromptAt(-20, 80, 11)).toBe(0);
    expect(railPromptAt(500, 80, 11)).toBe(10);
  });

  it('has nothing to pick with no prompts', () => {
    expect(railPromptAt(10, 80, 0)).toBeNull();
  });
});

describe('isTurnInView', () => {
  const promptRows = [2, 10, 30];

  it('counts a turn whose replies are on screen even if its prompt is above', () => {
    expect(isTurnInView(promptRows, 0, { start: 5, end: 8 })).toBe(true);
    expect(isTurnInView(promptRows, 1, { start: 5, end: 8 })).toBe(false);
  });

  it('counts every turn the screen spans', () => {
    const visible = { start: 8, end: 31 };
    expect(promptRows.map((_, i) => isTurnInView(promptRows, i, visible))).toEqual([true, true, true]);
  });

  it('runs the last turn to the end of the transcript', () => {
    expect(isTurnInView(promptRows, 2, { start: 50, end: 60 })).toBe(true);
    expect(isTurnInView(promptRows, 1, { start: 50, end: 60 })).toBe(false);
  });

  it('is false with nothing on screen', () => {
    expect(isTurnInView(promptRows, 0, null)).toBe(false);
  });
});

describe('currentTurn', () => {
  const promptRows = [2, 10, 30];

  it('prefers a prompt on screen', () => {
    expect(currentTurn(promptRows, { start: 8, end: 12 })).toBe(1);
  });

  it('falls back to the turn being read', () => {
    expect(currentTurn(promptRows, { start: 12, end: 20 })).toBe(1);
    expect(currentTurn(promptRows, { start: 40, end: 50 })).toBe(2);
  });

  it('has no turn above the first prompt', () => {
    expect(currentTurn(promptRows, { start: 0, end: 1 })).toBeNull();
  });
});
