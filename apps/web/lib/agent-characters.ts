/**
 * The drawn characters an agent can have as its avatar: 12 plants and 12
 * fruits, each a face with two eyes in one flat colour per part.
 *
 * An agent that never picked one gets one from its id, so it looks the same on
 * every screen and device without a write. Only the character and the
 * background are choices; the background is stored in `agent_profiles.color`,
 * by name, or as `#rrggbb` when it is a colour of the user's own.
 *
 * Coordinates are local to the head: (0, 0) is the middle of the face.
 */

import { hashString } from './project-icons';

export const AVATAR_BACKGROUNDS = {
  peach: '#FFDCC4',
  pink: '#FFD8E0',
  butter: '#FFEBB3',
  mint: '#C6EBDA',
  sky: '#C9E3FB',
  lilac: '#DFD8FC',
  periwinkle: '#B3CCFB',
  green: '#A3D9BF',
} as const;

type NamedBackground = keyof typeof AVATAR_BACKGROUNDS;
export type CustomBackground = `#${string}`;
export type AvatarBackground = NamedBackground | CustomBackground;

export const AVATAR_BACKGROUND_IDS: readonly NamedBackground[] = [
  'peach',
  'pink',
  'butter',
  'mint',
  'sky',
  'lilac',
  'periwinkle',
  'green',
];

export type AgentCharacter = {
  id: string;
  label: string;
  background: NamedBackground;
  /** SVG markup of the head, for a `0 0 128 128` view box. */
  art: string;
};

const INK = '#22252E';

const path = (d: string, fill: string, transform = '') =>
  `<path d="${d}" fill="${fill}"${transform ? ` transform="${transform}"` : ''}/>`;
const circle = (x: number, y: number, r: number, fill: string) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
const ellipse = (x: number, y: number, rx: number, ry: number, fill: string, turn = 0) =>
  `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${fill}"${
    turn ? ` transform="rotate(${turn} ${x} ${y})"` : ''
  }/>`;
const line = (d: string, stroke: string, width: number) =>
  `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
/** A filled shape with its corners rounded off by a stroke of the same colour. */
const rounded = (d: string, fill: string, width: number) =>
  `<path d="${d}" fill="${fill}" stroke="${fill}" stroke-width="${width}" stroke-linejoin="round"/>`;
const petal = (w: number, h: number) =>
  `M0 0C${-w} ${-h * 0.3} ${-w} ${-h * 0.82} 0 ${-h}C${w} ${-h * 0.82} ${w} ${-h * 0.3} 0 0Z`;
const at = (x: number, y: number, turn: number) => `translate(${x} ${y}) rotate(${turn})`;
const ringOfPetals = (
  count: number,
  distance: number,
  rx: number,
  ry: number,
  fills: readonly string[],
  offset = 0,
) =>
  Array.from(
    { length: count },
    (_, i) =>
      `<ellipse cx="0" cy="${-distance}" rx="${rx}" ry="${ry}" fill="${fills[i % fills.length]}" transform="rotate(${offset + (i * 360) / count})"/>`,
  ).join('');

// The right cheek is round; the left one runs off the edge in the same curve,
// so the lower left of the circle is always full.
const CHIN = 'C56 26 46 42 30 52V120H-84V60C-82 40-76 16-68-5';
const HEAD = `M0-47C33-47 53-27 55 3${CHIN}C-58-31-34-47 0-47Z`;
// Under a hat: the same face with a flat top, so nothing shows above the brim.
const HEAD_UNDER_HAT = `M0-22C30-22 53-16 55 3${CHIN}C-66-14-40-22 0-22Z`;
const HOOD =
  'M0-64C40-62 63-34 65 2C67 40 50 70 48 120H-100V40C-96 20-90 6-82-10C-70-42-42-64 0-64Z';
const BEHIND_ROUND_HEAD = 'M-52-12C-68 8-80 30-82 60V120H28V40Z';

type Drawing = {
  label: string;
  background: NamedBackground;
  face: string;
  blush: string;
  head?: string;
  scale?: number;
  /** How far the eyes and cheeks sit below the middle. */
  drop?: number;
  back?: string;
  front?: string;
};

const DRAWINGS: Record<string, Drawing> = {
  vicoa: {
    label: 'Vicoa',
    background: 'peach',
    face: '#D3E8FF',
    blush: '#FFA3B5',
    scale: 0.9,
    back: ringOfPetals(8, 52, 22, 25, ['#5C9EF6', '#82BAFB'], 12),
  },
  daisy: {
    label: 'Daisy',
    background: 'green',
    face: '#FFF1C7',
    blush: '#FFB38A',
    scale: 0.92,
    back: ringOfPetals(13, 57, 14.5, 25, ['#FFC733']),
  },
  sprout: {
    label: 'Sprout',
    background: 'butter',
    face: '#CDEFA0',
    blush: '#F9A88F',
    back:
      line('M0-44V-54', '#2F9A5B', 6) +
      path(petal(16, 40), '#43B86E', at(-1, -52, -70)) +
      path(petal(17, 42), '#2F9A5B', at(-1, -52, 64)),
  },
  bellflower: {
    label: 'Bellflower',
    background: 'lilac',
    face: '#FFECE6',
    blush: '#FF9DB0',
    drop: 9,
    back: line('M2-70C2-76 6-80 12-83', '#3FA968', 7),
    front:
      '<g transform="translate(0 -5)">' +
      rounded(
        'M0-68C24-68 36-52 42-38C48-26 56-18 66-12C58 0 46 0 36-8C28 4 10 4 0-7C-10 4-28 4-36-8C-46 0-58 0-66-12C-56-18-48-26-42-38C-36-52-24-68 0-68Z',
        '#F67BA0',
        3,
      ) +
      line('M-13-58C-20-42-30-26-36-12M13-58C20-42 30-26 36-12M0-58V-12', '#DE5F88', 3.4) +
      path(
        'M0-72C12-72 20-66 24-58C14-60 10-58 6-52C2-56-2-56-6-52C-10-58-14-60-24-58C-20-66-12-72 0-72Z',
        '#3FA968',
      ) +
      '</g>',
  },
  mushroom: {
    label: 'Mushroom',
    background: 'peach',
    face: '#FFF3DF',
    blush: '#FFB39A',
    drop: 6,
    head: HEAD_UNDER_HAT,
    front:
      path(
        'M-64-4C-66-44-38-69 0-69S62-46 61-7C61 2 52 3 43-1C20-13-20-13-46 1C-56 6-64 5-64-4Z',
        '#8879E8',
      ) +
      ellipse(-34, -33, 11, 8, '#C4BBFA', -35) +
      ellipse(6, -50, 12.5, 8.5, '#C4BBFA', 8) +
      ellipse(41, -26, 7.5, 10, '#C4BBFA', -28),
  },
  acorn: {
    label: 'Acorn',
    background: 'sky',
    face: '#F8CD97',
    blush: '#F0935F',
    drop: 5,
    head: HEAD_UNDER_HAT,
    front:
      line('M2-58C3-66 6-71 12-75', '#7E4B2B', 8) +
      path(
        'M-61-7C-62-42-36-61 0-61S59-42 58-9C58 0 49 1 41-3C18-14-18-14-43-1C-53 4-61 2-61-7Z',
        '#A3673F',
      ),
  },
  cactus: {
    label: 'Cactus',
    background: 'peach',
    face: '#6BC98D',
    blush: '#F79A8C',
    head: `M0-58C36-58 54-32 55 3${CHIN}C-58-38-36-58 0-58Z`,
    front:
      [
        [-36, -22],
        [-20, -38],
        [36, -20],
        [2, -28],
        [46, 8],
        [-47, 10],
      ]
        .map(([x, y]) => line(`M${x} ${y}v5`, '#D8F5DF', 3.6))
        .join('') +
      [0, 72, 144, 216, 288]
        .map(
          (turn) =>
            `<ellipse cx="18" cy="-69" rx="8.5" ry="11" fill="#FF6F94" transform="rotate(${turn} 18 -58)"/>`,
        )
        .join('') +
      circle(18, -58, 6, '#FFD75E'),
  },
  leaf: {
    label: 'Leaf',
    background: 'butter',
    face: '#FFF4DC',
    blush: '#FFB08F',
    drop: 4,
    front:
      path('M-70 6C-70-44-34-74 6-73C28-73 40-66 58-72C64-44 62-22 56-4C24-26-30-26-70 6Z', '#3DB883') +
      line(
        'M-54-16C-28-42 14-52 48-60M-14-42L-20-58M14-50L10-65M-2-46L10-32M24-54L36-40',
        '#93E0BC',
        4,
      ),
  },
  dandelion: {
    label: 'Dandelion',
    background: 'periwinkle',
    face: '#FFE9D8',
    blush: '#FFA99A',
    scale: 0.87,
    back:
      [
        [-52, -6, 17],
        [-50, -28, 18],
        [-34, -48, 19],
        [-10, -58, 19],
        [15, -57, 19],
        [37, -46, 19],
        [52, -26, 18],
        [57, -3, 17],
      ]
        .map(([x, y, r]) => circle(x, y, r, '#FFFFFF'))
        .join('') + circle(0, -30, 40, '#FFFFFF'),
    front:
      ellipse(0, -43, 42, 11, '#FFFFFF') +
      [
        [-32, -32, 13],
        [-11, -38, 14],
        [11, -38, 14],
        [32, -31, 13],
      ]
        .map(([x, y, r]) => circle(x, y, r, '#FFFFFF'))
        .join(''),
  },
  lotus: {
    label: 'Lotus',
    background: 'mint',
    face: '#FFE9EF',
    blush: '#FF9FBC',
    back: (
      [
        [-74, '#EF6E9A'],
        [74, '#EF6E9A'],
        [-46, '#F78FB2'],
        [46, '#F78FB2'],
        [-20, '#FFB3CB'],
        [20, '#FFB3CB'],
      ] satisfies [number, string][]
    )
      .map(([turn, fill]) => path(petal(24, 88), fill, at(0, 8, turn)))
      .join(''),
  },
  pine: {
    label: 'Pine',
    background: 'pink',
    face: '#FFE6CC',
    blush: '#FFA68C',
    drop: 6,
    head: HEAD_UNDER_HAT,
    front: rounded(
      'M2-75L26-50H17L42-26H33L56-7C22-19-22-19-56-7L-34-26H-43L-18-50H-27Z',
      '#2F9E77',
      8,
    ),
  },
  blossom: {
    label: 'Blossom',
    background: 'sky',
    face: '#FFDCE5',
    blush: '#FF9AB4',
    front:
      [0, 72, 144, 216, 288]
        .map((turn) =>
          path(
            'M0-3C-15-8-17-23-8-28Q-3-30 0-25Q3-30 8-28C17-23 15-8 0-3Z',
            '#FF7DA2',
            at(27, -41, turn + 8),
          ),
        )
        .join('') + circle(27, -41, 6, '#FFE07A'),
  },
  strawberry: {
    label: 'Strawberry',
    background: 'mint',
    face: '#FF8B8F',
    blush: '#F2566B',
    front:
      [
        [-40, -14],
        [-22, -22],
        [44, -10],
        [26, -20],
        [2, -16],
        [0, 34],
        [-14, 40],
        [15, 40],
      ]
        .map(([x, y]) => ellipse(x, y, 2.4, 3.6, '#FFE3B8'))
        .join('') +
      rounded(
        'M2-70L10-56L30-62L25-49L44-42L24-36L14-28L2-36L-10-28L-20-36L-40-42L-21-49L-26-62L-6-56Z',
        '#3FAF6C',
        5,
      ),
  },
  blueberry: {
    label: 'Blueberry',
    background: 'pink',
    face: '#8E9CF5',
    blush: '#F5A0CB',
    front: rounded(
      'M2-64L12-52L28-58L25-43L38-34L20-28L2-26L-16-28L-34-34L-21-43L-24-58L-8-52Z',
      '#5563CC',
      5,
    ),
  },
  peach: {
    label: 'Peach',
    background: 'sky',
    face: '#FFBFA8',
    blush: '#FF8D8B',
    head: `M8-55C16-47 53-42 55 3${CHIN}C-58-34-24-46 8-55Z`,
    back:
      path(petal(13, 36), '#2F9A5B', at(6, -50, 66)) +
      path(petal(11, 28), '#43B86E', at(6, -50, -40)),
    front: line('M8-52C0-44-3-36-2-26', '#FF9F90', 4),
  },
  lemon: {
    label: 'Lemon',
    background: 'lilac',
    face: '#FFE25E',
    blush: '#FFAF4A',
    head: `M4-66C12-66 13-57 18-49C42-42 54-24 55 3${CHIN}C-58-31-34-43-10-49C-5-57-4-66 4-66Z`,
    back: path(petal(13, 38), '#2F9A5B', at(12, -50, 62)),
  },
  pineapple: {
    label: 'Pineapple',
    background: 'pink',
    face: '#FFD257',
    blush: '#FF9A52',
    back: [
      [-62, 30],
      [62, 32],
      [-34, 36],
      [36, 36],
      [0, 38],
    ]
      .map(([turn, h], i) => path(petal(11, h), i % 2 ? '#2F9A5B' : '#43B86E', at(0, -40, turn)))
      .join(''),
    front: [
      [-34, -22],
      [-12, -32],
      [12, -31],
      [34, -20],
      [0, -16],
      [46, 6],
    ]
      .map(([x, y]) => line(`M${x - 5} ${y - 3}L${x} ${y + 3}L${x + 5} ${y - 3}`, '#F0AE2C', 3.4))
      .join(''),
  },
  watermelon: {
    label: 'Watermelon',
    background: 'peach',
    face: '#FFEFD9',
    blush: '#FF9F94',
    drop: 5,
    head: HEAD_UNDER_HAT,
    front:
      path(
        'M-61-8C-62-49-37-71 0-71S62-49 61-8C61 2 53 3 46-1C22-14-22-14-46-1C-53 3-61 2-61-8Z',
        '#6CC67F',
      ) +
      line('M-37-55C-45-42-48-28-47-10M-1-68C-4-52-4-36-1-18M35-56C43-43 46-29 46-11', '#349A5E', 7.5) +
      line('M-57-3C-24-17 24-17 57-3', '#FF6F7C', 7),
  },
  cherry: {
    label: 'Cherry',
    background: 'sky',
    face: '#FFE4DF',
    blush: '#FF9AA2',
    front:
      line('M30-66C20-60 13-52 11-42M30-66C34-58 38-50 39-40', '#3A9A5C', 4) +
      path(petal(9, 26), '#43B86E', at(30, -66, -72)) +
      circle(10, -34, 12.5, '#EB465E') +
      circle(40, -31, 12.5, '#D9324D'),
  },
  avocado: {
    label: 'Avocado',
    background: 'peach',
    face: '#EEF5B0',
    blush: '#F9B07F',
    scale: 0.95,
    back: path(HOOD, '#4F9E5B') + line('M2-64V-70', '#8E5B36', 8),
  },
  grape: {
    label: 'Grape',
    background: 'butter',
    face: '#F1E4FF',
    blush: '#F7A0CB',
    scale: 0.95,
    back:
      [
        [-52, -10, 20],
        [-42, -36, 20],
        [-16, -52, 20],
        [14, -53, 20],
        [40, -38, 20],
        [54, -12, 19],
        [57, 14, 17],
      ]
        .map(([x, y, r], i) => circle(x, y, r, i % 2 ? '#8A5FD3' : '#A47FE6'))
        .join('') +
      circle(0, -34, 36, '#8A5FD3') +
      line('M2-66V-74', '#3A9A5C', 5) +
      path(petal(10, 26), '#43B86E', at(2, -66, 58)),
    front:
      ellipse(0, -43, 36, 10, '#8A5FD3') +
      circle(-26, -34, 14, '#8A5FD3') +
      circle(0, -38, 15, '#A47FE6') +
      circle(26, -34, 14, '#8A5FD3'),
  },
  pear: {
    label: 'Pear',
    background: 'pink',
    face: '#DFE97C',
    blush: '#F9A87C',
    head: 'M4-67C24-67 27-46 38-31C50-17 56-4 56 10C56 30 46 44 30 54V120H-84V60C-83 42-78 24-69 6C-61-10-48-18-35-30C-22-42-16-67 4-67Z',
    back:
      line('M4-64C4-71 6-76 9-79', '#8E5B36', 6) +
      path(petal(11, 30), '#3BAA66', at(6, -62, 76)),
  },
  dragonfruit: {
    label: 'Dragon fruit',
    background: 'mint',
    face: '#FFF8F9',
    blush: '#FF9CBD',
    scale: 0.93,
    back:
      path(HOOD, '#F2578D') +
      [-48, -20, 10, 40, 70]
        .map(
          (turn) =>
            path('M-12-52C-12-66-6-74 4-82C12-72 13-62 12-52Z', '#F2578D', `rotate(${turn})`) +
            path(
              'M-5-70C-3-75 0-79 4-82C8-77 10-73 11-68C6-66 0-67-5-70Z',
              '#7CCB6B',
              `rotate(${turn})`,
            ),
        )
        .join(''),
    front: [
      [-30, -22],
      [-14, -34],
      [6, -28],
      [24, -34],
      [36, -16],
      [-4, -18],
      [46, 12],
    ]
      .map(([x, y]) => circle(x, y, 2.2, '#3A3F4C'))
      .join(''),
  },
  pumpkin: {
    label: 'Pumpkin',
    background: 'lilac',
    face: '#FFAE5E',
    blush: '#F47B45',
    head: 'M0-46C26-46 42-24 42 2S28 60 0 60S-42 28-42 2S-26-46 0-46Z',
    back:
      ellipse(-44, 2, 30, 42, '#F58F3C') +
      ellipse(44, 2, 30, 42, '#F58F3C') +
      path('M-8-40C-8-56-4-66 8-74L18-64C10-58 8-50 9-40Z', '#4FB573') +
      path(BEHIND_ROUND_HEAD, '#F58F3C'),
  },
};

const EYE_WIDTH = 10;
const EYE_HEIGHT = 23;
const EYE_GAP = 19;

function draw(drawing: Drawing): string {
  const eyeY = 5 + (drawing.drop ?? 0);
  const eyes = [-EYE_GAP, EYE_GAP]
    .map(
      (x) =>
        `<rect x="${x - EYE_WIDTH / 2}" y="${eyeY - EYE_HEIGHT / 2}" width="${EYE_WIDTH}" height="${EYE_HEIGHT}" rx="${EYE_WIDTH / 2}" fill="${INK}"/>`,
    )
    .join('');
  const cheeks =
    ellipse(-32, eyeY + 17, 8.5, 5.2, drawing.blush) + ellipse(33, eyeY + 17, 8.5, 5.2, drawing.blush);
  return (
    `<g transform="translate(59 82) rotate(14) scale(${drawing.scale ?? 1})">` +
    (drawing.back ?? '') +
    path(drawing.head ?? HEAD, drawing.face) +
    cheeks +
    eyes +
    (drawing.front ?? '') +
    '</g>'
  );
}

export const AGENT_CHARACTERS: readonly AgentCharacter[] = Object.entries(DRAWINGS).map(
  ([id, drawing]) => ({
    id,
    label: drawing.label,
    background: drawing.background,
    art: draw(drawing),
  }),
);

const BY_ID = new Map(AGENT_CHARACTERS.map((character) => [character.id, character]));

/** The character an agent has: the one picked, or the one its id gives it. An
 *  id this build doesn't know (a newer client's) counts as not picked. */
export function agentCharacter(seed: string, picked?: string | null): AgentCharacter {
  return (
    (picked ? BY_ID.get(picked) : undefined) ??
    AGENT_CHARACTERS[hashString(seed) % AGENT_CHARACTERS.length]
  );
}

function isNamedBackground(value: string): value is NamedBackground {
  return Object.hasOwn(AVATAR_BACKGROUNDS, value);
}

export function isCustomBackground(value: string): value is CustomBackground {
  return /^#[0-9a-f]{6}$/i.test(value);
}

export function backgroundColor(background: AvatarBackground): CustomBackground {
  return isNamedBackground(background) ? AVATAR_BACKGROUNDS[background] : background;
}

/** The background an agent's character stands on. */
export function agentBackground(
  character: AgentCharacter,
  picked?: string | null,
): AvatarBackground {
  return picked && (isNamedBackground(picked) || isCustomBackground(picked)) ? picked : character.background;
}

/** A character no agent in the list has yet, so a new one looks like itself. */
export function unusedCharacter(
  taken: ReadonlySet<string>,
  random: () => number = Math.random,
): AgentCharacter {
  const free = AGENT_CHARACTERS.filter((character) => !taken.has(character.id));
  const pool = free.length > 0 ? free : AGENT_CHARACTERS;
  return pool[Math.floor(random() * pool.length) % pool.length];
}
