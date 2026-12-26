import type { SkyHourId } from '@/components/landing/sky';
import { COMMENT_LINE, INITIAL_STATE, MESSAGE_LIST, QUOTE_MENU, QUOTED, SAY } from './demo-content';
import { demoReducer, type DemoAction, type DemoPanel, type DemoScene, type DemoState } from './demo-state';

/** Pace of what the tour types. */
export const KEY_MS = 28;

/** `to` is the `data-tour` of what the pointer goes to and presses. */
export type Step = { at: number; to?: string; action: DemoAction };

export type Scene = {
  id: string;
  tab: string;
  hour: SkyHourId;
  caption: string;
  open: DemoScene;
  /** Brings the phone to the front. */
  phoneFirst?: boolean;
  /** How long the tour stays, and what it does in that time. */
  ms: number;
  steps: Step[];
};

const CLOSED: DemoPanel = { open: false, tabs: [], active: null };
const CHANGES: DemoPanel = { open: true, tabs: ['changes'], active: 'changes' };

const press = (at: number, to: string, action: DemoAction): Step => ({ at, to, action });
const typed = (at: number, field: 'message' | 'comment' | 'commit', text: string): Step => ({ at, action: { type: 'type', field, text } });
const after = (at: number, text: string) => at + text.length * KEY_MS + 700;
const card = (at: number, worktree: string | null): Step => ({ at, to: worktree ? `worktree:${worktree}` : undefined, action: { type: 'pr-card', worktree } });

export const SCENES: Scene[] = [
  {
    id: 'parallel',
    tab: 'Run in parallel',
    hour: 'dawn',
    caption: 'Claude Code, Codex, OpenCode and more side by side, each on its own git worktree.',
    open: { view: 'chat', panel: CHANGES, phone: 'sessions', activeId: 'quote' },
    ms: 12500,
    steps: [
      press(6600, 'session:reconnect', { type: 'open-session', id: 'reconnect' }),
      press(9800, 'session:freeze', { type: 'open-session', id: 'freeze' }),
    ],
  },
  {
    id: 'quote',
    tab: 'Quote a reply',
    hour: 'dawn',
    caption: 'Select any part of a reply and add it to your next message, so the agent knows exactly what you mean.',
    open: { settle: ['quote'], view: 'chat', panel: CLOSED, phone: 'chat', activeId: 'quote' },
    ms: 12500,
    steps: [
      press(1500, `say:${QUOTED}`, { type: 'select', selection: { kind: 'reply', text: QUOTED } }),
      press(3000, 'add-to-chat', { type: 'quote', quote: { text: QUOTED } }),
      typed(3700, 'message', SAY.quote),
      press(after(3700, SAY.quote), 'send', { type: 'send', id: 'quote', text: SAY.quote }),
    ],
  },
  {
    id: 'files',
    tab: 'Open any file',
    hour: 'noon',
    caption: 'Click a file in the chat and it opens beside it. Browse the tree, edit, or run a command in a real terminal.',
    open: { settle: ['quote'], view: 'chat', panel: CLOSED, phone: 'files', activeId: 'quote-review' },
    ms: 9500,
    steps: [
      press(1600, `file:${MESSAGE_LIST}`, { type: 'open-tab', tab: `file:${MESSAGE_LIST}` }),
      press(4200, `tree:${QUOTE_MENU}`, { type: 'open-tab', tab: `file:${QUOTE_MENU}` }),
      press(6600, 'tree:apps/web/lib/quote.ts', { type: 'open-tab', tab: 'file:apps/web/lib/quote.ts' }),
    ],
  },
  {
    id: 'review',
    tab: 'Review the output',
    hour: 'noon',
    caption: 'Read every change next to the chat. Comment on a line, and the agent fixes it.',
    open: { settle: ['quote'], view: 'chat', panel: CHANGES, phone: 'changes', activeId: 'quote' },
    ms: 12000,
    steps: [
      press(1600, `line:${MESSAGE_LIST}:${COMMENT_LINE}`, { type: 'select', selection: { kind: 'line', path: MESSAGE_LIST, line: COMMENT_LINE } }),
      typed(2300, 'comment', SAY.comment),
      press(after(2300, SAY.comment), 'comment-done', {
        type: 'quote',
        quote: { text: 'message-list.tsx: onQuote: (quote: Quote) => void;', comment: SAY.comment },
      }),
      press(after(2300, SAY.comment) + 1300, 'send', { type: 'send', id: 'quote', text: '' }),
      { at: after(2300, SAY.comment) + 1400, action: { type: 'open-phone', screen: 'chat' } },
    ],
  },
  {
    id: 'git',
    tab: 'Git built in',
    hour: 'afternoon',
    caption: 'Commit from the app and follow each pull request in the sidebar: green while it is open, purple once it is merged.',
    open: { settle: ['quote'], view: 'chat', panel: CHANGES, phone: 'chat', activeId: 'quote' },
    ms: 17500,
    steps: [
      typed(1200, 'commit', SAY.commit),
      press(after(1200, SAY.commit), 'commit', { type: 'commit', worktree: 'quote-replies', message: SAY.commit }),
      typed(3600, 'message', SAY.openPr),
      press(after(3600, SAY.openPr), 'send', { type: 'send', id: 'quote', text: SAY.openPr }),
      card(8900, 'quote-replies'),
      card(11200, null),
      typed(11300, 'message', SAY.merge),
      press(after(11300, SAY.merge), 'send', { type: 'send', id: 'quote', text: SAY.merge }),
      card(14800, 'quote-replies'),
    ],
  },
  {
    id: 'tasks',
    tab: 'Plan on a board',
    hour: 'afternoon',
    caption: 'Keep the backlog next to the agents. Start a session from any task, and it moves across the board by itself.',
    open: { view: 'tasks', phone: 'tasks' },
    ms: 9000,
    steps: [press(2600, 'task:HAB-27', { type: 'start-task', id: 'HAB-27', agent: 'claude' })],
  },
  {
    id: 'steer',
    tab: 'Steer from your phone',
    hour: 'dusk',
    caption: 'Get a push when an agent needs you. Answer on the phone and the desktop carries on.',
    open: { view: 'chat', panel: CLOSED, phone: 'chat', activeId: 'freeze' },
    phoneFirst: true,
    ms: 11000,
    steps: [press(4000, 'phone:submit', { type: 'answer', id: 'freeze', option: 0 })],
  },
  {
    id: 'schedule',
    tab: 'Run on a schedule',
    hour: 'night',
    caption: 'Hand off the routine work. It runs while you sleep and is ready to read in the morning.',
    open: { view: 'automations', phone: 'automations' },
    ms: 9000,
    steps: [press(2800, 'run', { type: 'run-automation', id: 'deps' })],
  },
];

/** Every scene starts from the same place, whatever was done before it. */
export const sceneState = (scene: Scene): DemoState => demoReducer(INITIAL_STATE, { type: 'set-scene', scene: scene.open });
