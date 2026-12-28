// Same look as the chat scroller (see app/dashboard/sessions/[instanceId]/page.tsx).
// Defined here so vertical + horizontal scrollers across the panel stay consistent.
export const SCROLL_STYLE =
  '[&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar]:h-2 ' +
  '[&::-webkit-scrollbar-track]:bg-transparent ' +
  '[&::-webkit-scrollbar-thumb]:bg-(--scrollbar-thumb) [&::-webkit-scrollbar-thumb]:rounded-full';

/** The panel's surface, as a CSS value. Follows the site theme: `--panel` is
 *  #171717 in dark (what the panel used to hard-code) and white in light. Used
 *  by the CodeMirror editors and the commit graph, which need a real color
 *  string rather than a Tailwind class; JSX should prefer `bg-panel`. */
export const PANEL_BG = 'hsl(var(--panel))';

/** The panel's dropdown/menu surface — the shared `--menu` token (#2D2D2D in
 *  dark, white in light), so the panel's hand-positioned menus match the rest
 *  of the app's overlays. */
export const DROPDOWN_BG = 'hsl(var(--menu))';

// `.custom-scrollbar` (app/globals.css) for the panel's CodeMirror editors, which
// build their own scroller, so the class can't be set in JSX. Spread into each
// `EditorView.theme`.
export const CM_SCROLLBAR_WEBKIT = {
  '.cm-scroller::-webkit-scrollbar': { width: '6px', height: '6px' },
  '.cm-scroller::-webkit-scrollbar-track': { background: 'transparent' },
  '.cm-scroller::-webkit-scrollbar-thumb': {
    backgroundColor: 'var(--scrollbar-thumb)',
    borderRadius: '3px',
  },
  '.cm-scroller::-webkit-scrollbar-thumb:hover': {
    backgroundColor: 'var(--scrollbar-thumb-hover)',
  },
};

/** Firefox scrollbar props — merge into each editor theme's `.cm-scroller`
 *  block (can't live in {@link CM_SCROLLBAR_WEBKIT}, which would clobber the
 *  scroller's font rules on spread). */
export const CM_SCROLLBAR_FIREFOX = {
  scrollbarWidth: 'thin',
  scrollbarColor: 'var(--scrollbar-thumb) transparent',
};

// The tab strip overflows horizontally when there are many tabs; keep its
// scrollbar extra-thin (3px) so it doesn't eat into the compact tab row. Firefox
// gets `scrollbar-width: none` — its thin bar still reserves too much height in
// the short strip; the tabs remain wheel/trackpad-scrollable.
export const TAB_SCROLL_STYLE =
  '[&::-webkit-scrollbar]:h-[3px] ' +
  '[&::-webkit-scrollbar-track]:bg-transparent ' +
  '[&::-webkit-scrollbar-thumb]:bg-(--scrollbar-thumb) [&::-webkit-scrollbar-thumb]:rounded-full ' +
  '[scrollbar-width:none]';
