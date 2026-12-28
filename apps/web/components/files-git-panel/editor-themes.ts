import { syntaxHighlighting } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { color, oneDarkHighlightStyle } from '@codemirror/theme-one-dark';
import { EditorView } from '@codemirror/view';
import { DROPDOWN_BG } from './styles';

const tint = (alpha: number) => `hsl(var(--foreground) / ${alpha})`;

const ACTIVE_LINE = {
  '.cm-activeLine': { backgroundColor: tint(0.04) },
  '.cm-activeLineGutter': { backgroundColor: tint(0.08) },
};

/** One Dark's syntax colors on the app's own greys: the package's `oneDark`
 *  would paint its blue-grey background over the `PANEL_BG` each editor sets. */
const editorDarkTheme: Extension = [
  EditorView.theme(
    {
      '&': { color: color.ivory },
      '.cm-content': { caretColor: color.cursor },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: color.cursor },
      '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
        { backgroundColor: tint(0.18) },
      ...ACTIVE_LINE,
      '.cm-selectionMatch': { backgroundColor: '#aafe661a' },
      '&.cm-focused .cm-matchingBracket, &.cm-focused .cm-nonmatchingBracket': { backgroundColor: tint(0.2) },
      '.cm-gutters': { color: 'hsl(var(--muted-foreground) / 0.6)' },
      '.cm-foldPlaceholder': { backgroundColor: 'transparent', border: 'none', color: '#ddd' },
      '.cm-panels, .cm-tooltip': { backgroundColor: DROPDOWN_BG, color: color.ivory },
      '.cm-tooltip': { border: 'none' },
      '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: tint(0.1), color: color.ivory },
    },
    { dark: true },
  ),
  syntaxHighlighting(oneDarkHighlightStyle),
];

/** Only replaces CodeMirror's pale blue current-line mark: `basicSetup` already
 *  brings a light syntax palette. */
const editorLightTheme: Extension = EditorView.theme(ACTIVE_LINE);

export const editorTheme = (dark: boolean): Extension => (dark ? editorDarkTheme : editorLightTheme);
