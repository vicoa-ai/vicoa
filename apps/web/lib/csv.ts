/** One record. `line` is the 1-based line it starts on in the file: a quoted
 *  cell can hold line breaks, so it isn't the record's index. */
export interface CsvRow {
  cells: string[];
  line: number;
}

const DELIMITERS = [',', ';', '\t'] as const;

/** A `.tsv` is tab-separated. A `.csv` may be any of them (a spreadsheet in a
 *  locale with decimal commas writes `;`): the one its first line has most of. */
export function csvDelimiter(name: string, text: string): string {
  if (/\.tsv$/i.test(name)) return '\t';
  const counts = new Map<string, number>();
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && char === '\n') break;
    else if (!quoted) counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  return DELIMITERS.reduce((best, d) => ((counts.get(d) ?? 0) > (counts.get(best) ?? 0) ? d : best));
}

/** RFC 4180, forgiving: rows may differ in length, a quote inside an unquoted
 *  cell is itself, and an unclosed quote runs to the end. Blank lines are
 *  skipped. */
export function parseCsv(text: string, delimiter: string): CsvRow[] {
  const rows: CsvRow[] = [];
  let line = 1;
  let row: CsvRow = { cells: [], line };
  let cell = '';
  let quoted = false;
  const endRow = () => {
    row.cells.push(cell);
    if (row.cells.length > 1 || cell !== '') rows.push(row);
    cell = '';
    row = { cells: [], line };
  };
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const char = text[i];
    if (char === '\n') line++;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === delimiter) {
      row.cells.push(cell);
      cell = '';
    } else if (char === '\n') endRow();
    else if (char !== '\r' || text[i + 1] !== '\n') cell += char;
  }
  endRow();
  return rows;
}
