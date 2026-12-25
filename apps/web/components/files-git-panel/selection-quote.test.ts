import { Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { codeQuote } from './selection-quote';

const doc = Text.of(['def total(items):', '    return sum(items)', '', 'print(total([1]))']);
const at = (line: number, column: number) => doc.line(line).from + column;
const quote = (from: number, to: number, original = false) => codeQuote({ path: 'a.py', doc, from, to, original });

describe('codeQuote', () => {
  it('names the lines, then quotes them', () => {
    expect(quote(at(1, 0), at(2, 21))).toBe('a.py:1-2\ndef total(items):\n    return sum(items)');
  });

  it('quotes part of a line as selected', () => {
    expect(quote(at(2, 11), at(2, 21))).toBe('a.py:2\nsum(items)');
  });

  it('keeps the indentation when the selection starts at the code after it', () => {
    expect(quote(at(2, 4), at(2, 21))).toBe('a.py:2\n    return sum(items)');
  });

  it('leaves out a last line the selection only touches the start of', () => {
    expect(quote(at(1, 0), at(2, 0))).toBe('a.py:1\ndef total(items):');
  });

  it('is nothing for blank space', () => {
    expect(quote(at(3, 0), at(4, 0))).toBeNull();
    expect(quote(at(2, 0), at(2, 4))).toBeNull();
  });

  it('says when the lines are those of the version before the changes', () => {
    expect(quote(at(4, 0), at(4, 5), true)).toBe('a.py:4 (before the changes)\nprint');
  });
});
