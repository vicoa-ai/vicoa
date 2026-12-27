/**
 * While a browser tab has the focus, keys with a fixed meaning in every browser
 * act on the page, whatever the app uses them for elsewhere.
 */

export type PageCommand =
  | 'address'
  | 'reload'
  | 'hard-reload'
  | 'find'
  | 'back'
  | 'forward'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'devtools'
  | 'pick';

/** A key press with the modifiers as the keyboard has them, not "the primary
 *  one": the desktop shell matches these against a page's raw input. */
export interface Chord {
  code: string;
  meta: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

type Modifier = 'primary' | 'ctrl' | 'alt' | 'shift';

export function chord(mac: boolean, code: string, ...modifiers: Modifier[]): Chord {
  const has = (modifier: Modifier) => modifiers.includes(modifier);
  return {
    code,
    meta: mac && has('primary'),
    ctrl: has('ctrl') || (!mac && has('primary')),
    alt: has('alt'),
    shift: has('shift'),
  };
}

function pageKeys(mac: boolean): [PageCommand, Chord][] {
  const key = (code: string, ...modifiers: Modifier[]) => chord(mac, code, 'primary', ...modifiers);
  return [
    ['address', key('KeyL')],
    ['reload', key('KeyR')],
    ['hard-reload', key('KeyR', 'shift')],
    ['find', key('KeyF')],
    ['back', key('BracketLeft')],
    ['forward', key('BracketRight')],
    ['zoom-in', key('Equal')],
    ['zoom-in', key('Equal', 'shift')],
    ['zoom-in', key('NumpadAdd')],
    ['zoom-out', key('Minus')],
    ['zoom-out', key('NumpadSubtract')],
    ['zoom-reset', key('Digit0')],
    ['devtools', mac ? key('KeyI', 'alt') : key('KeyI', 'shift')],
    ['pick', key('KeyC', 'shift')],
    ...(mac
      ? []
      : ([
          ['back', chord(mac, 'ArrowLeft', 'alt')],
          ['forward', chord(mac, 'ArrowRight', 'alt')],
          ['reload', chord(mac, 'F5')],
          ['devtools', chord(mac, 'F12')],
        ] satisfies [PageCommand, Chord][])),
  ];
}

export function sameChord(a: Chord, b: Chord): boolean {
  return a.code === b.code && a.meta === b.meta && a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift;
}

export function eventChord(event: Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>): Chord {
  return { code: event.code, meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey };
}

export function pageCommand(pressed: Chord, mac: boolean): PageCommand | null {
  return pageKeys(mac).find(([, keys]) => sameChord(keys, pressed))?.[0] ?? null;
}

export function chordsTakenFromPage(appKeys: readonly Chord[], mac: boolean): Chord[] {
  const taken: Chord[] = [];
  for (const keys of [...pageKeys(mac).map(([, keys]) => keys), ...appKeys]) {
    if (!taken.some((other) => sameChord(other, keys))) taken.push(keys);
  }
  return taken;
}
