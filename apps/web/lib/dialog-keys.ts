/**
 * Kept free of the DOM so the rules can be tested on their own; the dialog
 * gathers these facts from the event and acts on the answer.
 */

export type DialogKeyAction =
  | 'confirm'
  | 'cancel'
  | 'block'
  | 'pass';

export interface DialogKeyEvent {
  key: string;
  repeat: boolean;
  /** An IME is composing: Enter commits the candidate, Escape cancels it. */
  composing: boolean;
  modified: boolean;
  /** The key went to an element inside this dialog. Otherwise focus was left
      on the page behind it (the button that opened it, the chat box). */
  inside: boolean;
  handled: boolean;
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
    if (e.repeat || e.modified || e.ownsEnter) return 'pass';
    return 'confirm';
  }
  if (e.key === 'Escape') return 'cancel';
  return e.repeat || e.modified ? 'block' : 'confirm';
}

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
