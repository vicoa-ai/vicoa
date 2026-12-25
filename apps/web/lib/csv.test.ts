import { describe, expect, it } from 'vitest';
import { csvDelimiter, parseCsv } from './csv';

const cells = (text: string, delimiter = ',') => parseCsv(text, delimiter).map((r) => r.cells);

describe('parseCsv', () => {
  it('splits rows and cells, with or without a trailing newline', () => {
    expect(cells('a,b\n1,2\n')).toEqual([['a', 'b'], ['1', '2']]);
    expect(cells('a,b\r\n1,2')).toEqual([['a', 'b'], ['1', '2']]);
  });

  it('keeps empty cells and skips blank lines', () => {
    expect(cells('a,,c\n\n,\n')).toEqual([['a', '', 'c'], ['', '']]);
    expect(cells('')).toEqual([]);
  });

  it('reads quoted cells: delimiters, doubled quotes and line breaks', () => {
    expect(cells('"a,b","say ""hi""","two\nlines"\nx,y,z')).toEqual([
      ['a,b', 'say "hi"', 'two\nlines'],
      ['x', 'y', 'z'],
    ]);
  });

  it('leaves a quote in the middle of a cell alone', () => {
    expect(cells('6" pipe,2')).toEqual([['6" pipe', '2']]);
  });

  it('drops a byte order mark, so a quoted first cell still reads as one', () => {
    expect(cells('\uFEFF"id",name')).toEqual([['id', 'name']]);
  });

  it('says which line of the file each record starts on', () => {
    expect(parseCsv('h\n"two\nlines"\n\nlast', ',').map((r) => r.line)).toEqual([1, 2, 5]);
  });
});

describe('csvDelimiter', () => {
  it('goes by the first line, outside its quotes', () => {
    expect(csvDelimiter('a.csv', 'x,y,z\n1;2;3;4')).toBe(',');
    expect(csvDelimiter('a.csv', '"a,b,c";d;e')).toBe(';');
    expect(csvDelimiter('a.csv', 'one column')).toBe(',');
  });

  it('is a tab for .tsv', () => {
    expect(csvDelimiter('a.TSV', 'x,y')).toBe('\t');
  });
});
