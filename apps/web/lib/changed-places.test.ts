import { describe, expect, it } from 'vitest';
import { changedPlaces } from './changed-places';

describe('changedPlaces', () => {
  it('is zero for the same order', () => {
    expect(changedPlaces(['a', 'b', 'c'], ['a', 'b', 'c'])).toBe(0);
  });

  it('counts a row sent to the top as one', () => {
    expect(changedPlaces(['a', 'b', 'c', 'd'], ['d', 'a', 'b', 'c'])).toBe(1);
  });

  it('counts a row sent to the bottom as one', () => {
    expect(changedPlaces(['a', 'b', 'c', 'd'], ['b', 'c', 'd', 'a'])).toBe(1);
  });

  it('counts rows that came and rows that went', () => {
    expect(changedPlaces(['a', 'b', 'c'], ['a', 'x', 'c', 'y'])).toBe(3);
  });

  it('counts all but one row of a reversed list', () => {
    expect(changedPlaces(['a', 'b', 'c', 'd'], ['d', 'c', 'b', 'a'])).toBe(3);
  });

  it('counts every row when nothing is shared', () => {
    expect(changedPlaces(['a', 'b'], ['x', 'y', 'z'])).toBe(5);
    expect(changedPlaces([], ['x'])).toBe(1);
  });
});
