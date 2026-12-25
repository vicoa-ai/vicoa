import { describe, expect, test } from 'vitest';
import {
  CHANGES_TREE_FROM_PX,
  FILE_MIN_PX,
  TREE_DEFAULT_PX,
  TREE_MIN_PX,
  changesTreeColumn,
  treeColumnWidth,
} from './file-tree-width';

describe('treeColumnWidth', () => {
  test('a wide tab gives the tree the width it was dragged to', () => {
    expect(treeColumnWidth(1200, 300)).toBe(300);
  });

  test('the file keeps its minimum: a narrower tab narrows the tree first', () => {
    expect(treeColumnWidth(FILE_MIN_PX + 180, TREE_DEFAULT_PX)).toBe(180);
  });

  test('no column once the tree would be under its own minimum', () => {
    expect(treeColumnWidth(FILE_MIN_PX + TREE_MIN_PX, TREE_DEFAULT_PX)).toBe(TREE_MIN_PX);
    expect(treeColumnWidth(FILE_MIN_PX + TREE_MIN_PX - 1, TREE_DEFAULT_PX)).toBeNull();
    expect(treeColumnWidth(0, TREE_DEFAULT_PX)).toBeNull();
  });

  test('never narrower than the minimum, however far it is dragged', () => {
    expect(treeColumnWidth(1200, 20)).toBe(TREE_MIN_PX);
  });
});

test('changesTreeColumn waits for more room than the tree beside a file does', () => {
  expect(treeColumnWidth(CHANGES_TREE_FROM_PX - 1, TREE_DEFAULT_PX)).toBe(TREE_DEFAULT_PX);
  expect(changesTreeColumn(CHANGES_TREE_FROM_PX - 1, TREE_DEFAULT_PX)).toBeNull();
  expect(changesTreeColumn(CHANGES_TREE_FROM_PX, TREE_DEFAULT_PX)).toBe(TREE_DEFAULT_PX);
});
