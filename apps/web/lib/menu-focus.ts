/**
 * `onCloseAutoFocus` for a Radix menu, which otherwise pulls the focus back to
 * its trigger after closing, even from a dialog the chosen item opened.
 */
export function keepMovedFocus(event: Event): void {
  const active = document.activeElement;
  if (active && active !== document.body) event.preventDefault();
}
