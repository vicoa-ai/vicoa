'use client';

import { useMemo } from 'react';

import { csvDelimiter, parseCsv, type CsvRow } from '@/lib/csv';
import { SCROLL_STYLE } from './styles';

/** Every cell is in the page, so ⌘F and a selection reach all of them; past
 *  this many, drawing the table takes long enough to notice. */
const MAX_CELLS = 40_000;

const CELL = 'max-w-[28rem] truncate whitespace-pre border-b border-r border-border/60 px-2 py-1 text-left align-top';
const LINE_CELL =
  'sticky left-0 select-none border-b border-r border-border/60 bg-panel px-2 py-1 text-right align-top tabular-nums text-muted-foreground/60';

function Cells({ row, columns, header = false }: { row: CsvRow; columns: number; header?: boolean }) {
  const Cell = header ? 'th' : 'td';
  return Array.from({ length: columns }, (_, i) => (
    <Cell key={i} className={header ? `${CELL} sticky top-0 bg-panel font-medium` : CELL} title={row.cells[i]}>
      {row.cells[i]}
    </Cell>
  ));
}

export function CsvTable({ name, content, truncated }: { name: string; content: string; truncated: boolean }) {
  const rows = useMemo(() => parseCsv(content, csvDelimiter(name, content)), [name, content]);
  const columns = rows.reduce((widest, row) => Math.max(widest, row.cells.length), 0);
  const [header, ...body] = rows;
  if (!header) {
    return <div className="flex h-full items-center justify-center text-sm text-muted-foreground">This file is empty</div>;
  }
  const shown = body.slice(0, Math.max(1, Math.floor(MAX_CELLS / columns)));
  const cut = shown.length < body.length;
  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Focusable, so a click in the table brings ⌘F and the arrow keys to it. */}
      <div tabIndex={0} className={`min-h-0 flex-1 overflow-auto outline-none ${SCROLL_STYLE}`}>
        <table className="border-separate border-spacing-0 font-mono text-xs">
          <thead>
            <tr data-line={header.line}>
              <th className={`${LINE_CELL} top-0 z-10 font-normal`}>{header.line}</th>
              <Cells row={header} columns={columns} header />
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr key={row.line} data-line={row.line} className="hover:bg-foreground/[0.03]">
                <td className={LINE_CELL}>{row.line}</td>
                <Cells row={row} columns={columns} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(cut || truncated) && (
        <div className="flex-shrink-0 border-t border-border/60 px-3 py-1.5 text-[11px] text-muted-foreground/60">
          {cut
            ? `Showing the first ${shown.length.toLocaleString()} rows. The source view has more.`
            : 'Showing the first 1 MB of this file. Download it to get all of it.'}
        </div>
      )}
    </div>
  );
}
