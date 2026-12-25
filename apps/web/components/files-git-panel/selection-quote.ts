import type { Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

function lineRange(first: number, last: number): string {
  return first === last ? `${first}` : `${first}-${last}`;
}

/**
 * A selection in a file as a chat quote: `path:12-18` on a line of its own,
 * then the text, so the agent can find the place. Null when only blank space is
 * selected.
 */
export function codeQuote({
  path,
  doc,
  from,
  to,
  original = false,
}: {
  path: string;
  doc: Text;
  from: number;
  to: number;
  /** `doc` is the file before its changes, so its lines are the old ones. */
  original?: boolean;
}): string | null {
  const first = doc.lineAt(from);
  const end = doc.lineAt(to);
  const last = to === end.from && end.number > first.number ? doc.line(end.number - 1) : end;
  const start = doc.sliceString(first.from, from).trim() ? from : first.from;
  const text = doc.sliceString(start, Math.min(to, last.to));
  if (!text.trim()) return null;
  return `${path}:${lineRange(first.number, last.number)}${original ? ' (before the changes)' : ''}\n${text}`;
}

function rowLine(node: Node | null): number | null {
  const element = node instanceof Element ? node : node?.parentElement;
  const line = Number(element?.closest<HTMLElement>('[data-line]')?.dataset.line);
  return line > 0 ? line : null;
}

/** The quote for a selection in the file viewer: from the editor's own
 *  document (the DOM holds only the lines on screen), or, in a read-only view,
 *  from the page, with line numbers where its rows carry `data-line`. */
export function quoteFileSelection(path: string, selection: Selection, host: Element): string | null {
  const editor = host.closest<HTMLElement>('.cm-editor');
  if (editor) {
    const view = EditorView.findFromDOM(editor);
    if (!view) return null;
    const { from, to } = view.state.selection.main;
    if (from === to) return null;
    return codeQuote({ path, doc: view.state.doc, from, to, original: editor.classList.contains('cm-merge-a') });
  }
  const text = selection.toString();
  if (!text.trim()) return null;
  const lines = [rowLine(selection.anchorNode), rowLine(selection.focusNode)].filter((l) => l !== null);
  const where = lines.length === 2 ? `:${lineRange(Math.min(...lines), Math.max(...lines))}` : '';
  return `${path}${where}\n${text}`;
}
