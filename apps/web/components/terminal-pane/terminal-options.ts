// xterm options and a fixed dark theme. xterm needs literal colors, so these copy
// the dark tokens in app/globals.css (background #171717, muted #262626). ANSI
// colors are Tailwind's 400 series, 300 for the bright ones, neutral for the greys.

import type { ITerminalOptions, ITheme } from '@xterm/xterm';
import { openTerminalLink } from './terminal-links';

export const VICOA_TERMINAL_BACKGROUND = '#171717';

export const VICOA_TERMINAL_THEME: ITheme = {
  background: VICOA_TERMINAL_BACKGROUND,
  foreground: '#E5E5E5',
  cursor: '#E5E5E5',
  cursorAccent: VICOA_TERMINAL_BACKGROUND,
  selectionBackground: 'rgba(163, 163, 163, 0.30)',
  black: '#262626',
  red: '#F87171',
  green: '#4ADE80',
  yellow: '#FACC15',
  blue: '#60A5FA',
  magenta: '#C084FC',
  cyan: '#22D3EE',
  white: '#E5E5E5',
  brightBlack: '#737373',
  brightRed: '#FCA5A5',
  brightGreen: '#86EFAC',
  brightYellow: '#FDE047',
  brightBlue: '#93C5FD',
  brightMagenta: '#D8B4FE',
  brightCyan: '#67E8F9',
  brightWhite: '#FAFAFA',
  // `--scrollbar-thumb` and `--scrollbar-thumb-hover` over the dark `--foreground`,
  // as literals because xterm can't read CSS variables.
  scrollbarSliderBackground: 'rgba(250, 250, 250, 0.18)',
  scrollbarSliderHoverBackground: 'rgba(250, 250, 250, 0.32)',
  scrollbarSliderActiveBackground: 'rgba(250, 250, 250, 0.40)',
};

// Defaults trimmed to what stable @xterm/xterm 6.0.0 supports (the
// `scrollbar.width` / `vtExtensions.kittyKeyboard` options are 6.1-beta only).
// WebGL, ligatures, and IME layers are intentionally out of scope (v1).
export function buildTerminalOptions(): ITerminalOptions {
  return {
    // Unicode11Addon requires the proposed API surface.
    allowProposedApi: true,
    cursorBlink: true,
    cursorStyle: 'block',
    // Only block cursors benefit from the inactive outline.
    cursorInactiveStyle: 'outline',
    fontSize: 14,
    // Symbols-only Nerd Font first (bundled, see terminal-fonts.css) supplies
    // powerline + Nerd Font icon glyphs; it has no Latin glyphs, so the browser
    // falls through to the cross-platform monospace text chain for all normal
    // characters and cell-width measurement.
    fontFamily:
      '"Symbols Nerd Font Mono", "SF Mono", Menlo, Monaco, "Cascadia Mono", ' +
      'Consolas, "DejaVu Sans Mono", "Liberation Mono", "JetBrains Mono", monospace',
    fontWeight: '400',
    fontWeightBold: '600',
    scrollback: 5000,
    allowTransparency: false,
    // Agent CLIs render body text ANSI white/bright-white; keep those cells
    // readable regardless of theme.
    minimumContrastRatio: 4.5,
    // On macOS, non-US layouts rely on Option to compose @ and €.
    macOptionIsMeta: false,
    macOptionClickForcesSelection: true,
    drawBoldTextInBrightColors: true,
    // OSC 8 hyperlinks (agent CLIs emit them for docs/PR URLs). Plain `http://`
    // text is handled by the WebLinksAddon; both activate the same way —
    // ⌘/Ctrl+click, opened outside the app. xterm only forwards http(s) here
    // unless `allowNonHttpProtocols` is set, which it isn't.
    linkHandler: { activate: openTerminalLink },
    theme: VICOA_TERMINAL_THEME,
  };
}
