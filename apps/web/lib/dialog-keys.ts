/**
 * What Enter and Escape do while a dialog (`components/ui/dialog.tsx`) is
 * open: Enter presses the dialog's confirm button (the one marked
 * `data-dialog-confirm`), Escape closes it as Cancel does.
 *
 * Kept free of the DOM so the rules can be tested on their own; the dialog
 * gathers these facts from the event and acts on the answer.
 */

export type DialogKeyAction =
  /** Press the dialog's confirm button. */
  | 'confirm'
  /** Close the dialog, as Cancel does. */
  | 'cancel'
  /** Nothing to do, but the page behind the dialog must not get the key. */
  | 'block'
  /** Not the dialog's key: leave the event alone. */
  | 'pass';

export interface DialogKeyEvent {
  key: string;
  /** Held down: auto-repeat never confirms, or one press could confirm twice. */
  repeat: boolean;
  /** An IME is composing: Enter commits the candidate, Escape cancels it. */
  composing: boolean;
  /** Shift, Alt, Ctrl or Meta is held. */
  modified: boolean;
  /** The key went to an element inside this dialog. Otherwise focus was left
      on the page behind it (the button that opened it, the chat box). */
  inside: boolean;
  /** Something inside the dialog already handled the key (preventDefault). */
  handled: boolean;
  /** The element with focus acts on Enter itself: a field, a button, a link. */
  ownsEnter: boolean;
  /** A menu, select or popover is open; it takes Enter and Escape first. */
  popperOpen: boolean;
}

export function dialogKeyAction(e: DialogKeyEvent): DialogKeyAction {
  if (e.key !== 'Enter' && e.key !== 'Escape') return 'pass';
  if (e.composing || e.popperOpen) return 'pass';
  if (e.inside) {
    if (e.handled) return 'pass';
    if (e.key === 'Escape') return 'cancel';
    // A focused Cancel cancels, a text field keeps its own Enter (newline,
    // submit, pick a suggestion).
    if (e.repeat || e.modified || e.ownsEnter) return 'pass';
    return 'confirm';
  }
  // The dialog is modal: a key aimed at the page behind it is the dialog's.
  if (e.key === 'Escape') return 'cancel';
  return e.repeat || e.modified ? 'block' : 'confirm';
}

/** Elements that do something with Enter on their own. */
export const ENTER_OWNER_SELECTOR = [
  'input',
  'textarea',
  'select',
  'button',
  'a[href]',
  '[contenteditable]:not([contenteditable="false"])',
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="combobox"]',
  '[role="textbox"]',
  '[role="option"]',
  '[role="menuitem"]',
].join(', ');
