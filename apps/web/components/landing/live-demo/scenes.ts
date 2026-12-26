import type { SkyHourId } from '@/components/landing/sky';
import { COMMENT_LINE, INITIAL_STATE, MESSAGE_LIST, QUOTED, SAY } from './demo-content';
import { demoReducer, type DemoAction, type DemoPanel, type DemoScene, type DemoState, type TypingField } from './demo-state';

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
const FILE_OPEN: DemoPanel = { open: true, tabs: ['changes', `file:${MESSAGE_LIST}`], active: `file:${MESSAGE_LIST}` };
/** Nothing else finishes while these scenes play, so the only push is theirs. */
const QUIET = ['quote', 'reconnect'];

const press = (at: number, to: string, action: DemoAction): Step => ({ at, to, action });
const typed = (at: number, field: TypingField, text: string): Step => ({ at, action: { type: 'type', field, text } });
const after = (at: number, text: string) => at + text.length * KEY_MS + 700;
const card = (at: number, worktree: string | null): Step => ({ at, to: worktree ? `worktree:${worktree}` : undefined, action: { type: 'pr-card', worktree } });

export const SCENES: Scene[] = [
  {
    id: 'orchestrate',
    tab: 'Orchestrate agents',
    hour: 'dawn',
    caption: 'Claude Code, Codex, OpenCode and more at the same time, each on its own git worktree, with terminals, files and tasks beside the chat.',
    open: { view: 'chat', phone: 'sessions', activeId: 'quote' },
    ms: 17500,
    steps: [
      press(6000, 'session:reconnect', { type: 'open-session', id: 'reconnect' }),
      press(10000, 'session:freeze', { type: 'open-session', id: 'freeze' }),
      press(12200, 'desktop:submit', { type: 'answer', id: 'freeze', option: 0 }),
    ],
  },
  {
    id: 'review',
    tab: 'Review the output',
    hour: 'noon',
    caption: 'Quote part of a reply, open a file and comment on a line, then send it all as one message.',
    open: { settle: ['quote'], view: 'chat', panel: CLOSED, phone: 'chat', activeId: 'quote' },
    ms: 20500,
    steps: [
      press(1500, `say:${QUOTED}`, { type: 'select', selection: { kind: 'reply', text: QUOTED } }),
      press(2800, 'add-to-chat', { type: 'add-quote', quote: { text: QUOTED }, ask: true }),
      typed(3400, 'comment', SAY.quote),
      press(after(3400, SAY.quote), 'comment-done', { type: 'comment-quote', comment: SAY.quote }),
      press(6200, `file:${MESSAGE_LIST}`, { type: 'open-tab', tab: `file:${MESSAGE_LIST}` }),
      press(8000, `line:${MESSAGE_LIST}:${COMMENT_LINE}`, { type: 'select', selection: { kind: 'line', path: MESSAGE_LIST, line: COMMENT_LINE } }),
      typed(8600, 'comment', SAY.comment),
      press(after(8600, SAY.comment), 'comment-done', {
        type: 'add-quote',
        quote: { text: 'onQuote: (quote: Quote) => void;', source: `message-list.tsx:${COMMENT_LINE + 1}`, comment: SAY.comment },
      }),
      typed(11600, 'message', SAY.review),
      press(after(11600, SAY.review), 'send', { type: 'send', id: 'quote', text: SAY.review }),
    ],
  },
  {
    id: 'git',
    tab: 'Git built in',
    hour: 'noon',
    caption: 'See what changed in one file or in all of them, commit, and follow the pull request until it is merged.',
    open: { settle: ['quote'], view: 'chat', panel: FILE_OPEN, phone: 'changes', activeId: 'quote' },
    ms: 21500,
    steps: [
      press(1500, 'view-changes', { type: 'toggle-diff', path: MESSAGE_LIST }),
      press(4400, 'tab:changes', { type: 'open-tab', tab: 'changes' }),
      typed(6000, 'commit', SAY.commit),
      press(after(6000, SAY.commit), 'commit', { type: 'commit', worktree: 'quote-replies', message: SAY.commit }),
      { at: 8000, action: { type: 'open-phone', screen: 'chat' } },
      typed(8200, 'message', SAY.openPr),
      press(after(8200, SAY.openPr), 'send', { type: 'send', id: 'quote', text: SAY.openPr }),
      card(13000, 'quote-replies'),
      card(15200, null),
      typed(15400, 'message', SAY.merge),
      press(after(15400, SAY.merge), 'send', { type: 'send', id: 'quote', text: SAY.merge }),
      card(18800, 'quote-replies'),
    ],
  },
  {
    id: 'tasks',
    tab: 'Assign tasks to agents',
    hour: 'afternoon',
    caption: 'Give a task to an agent the way you would to a teammate. It starts by itself, reports back, and moves the card.',
    open: { settle: QUIET, view: 'tasks', taskId: null, phone: 'tasks' },
    ms: 15000,
    steps: [
      press(1700, 'card:VIC-55', { type: 'open-task', id: 'VIC-55' }),
      press(3500, 'assignee', { type: 'pick-assignee', open: true }),
      press(5000, 'assign:codex', { type: 'assign', id: 'VIC-55', to: 'codex' }),
      press(12300, 'board', { type: 'open-task', id: null }),
    ],
  },
  {
    id: 'team',
    tab: 'Work as a team',
    hour: 'afternoon',
    caption: 'Mention an agent in a comment and it gets to work. Then steer the same session together, whoever started it.',
    open: { settle: QUIET, view: 'tasks', panel: CLOSED, taskId: 'HAB-21', phone: 'tasks' },
    ms: 16500,
    steps: [
      { at: 1800, action: { type: 'comment', id: 'HAB-21', from: 'maya', text: `@Claude Code ${SAY.maya}` } },
      press(5000, 'open:new-1', { type: 'open-session', id: 'new-1' }),
      typed(6500, 'message', SAY.saleEnds),
      press(after(6500, SAY.saleEnds), 'send', { type: 'send', id: 'new-1', text: SAY.saleEnds }),
      { at: 10900, action: { type: 'send', id: 'new-1', from: 'maya', text: SAY.countdown } },
    ],
  },
  {
    id: 'steer',
    tab: 'Steer from your phone',
    hour: 'dusk',
    caption: 'Get a push when an agent needs you. Answer on the phone and the desktop carries on.',
    open: { settle: QUIET, asks: 'freeze', view: 'chat', panel: CLOSED, phone: 'lock', activeId: 'freeze', clock: '7:12' },
    phoneFirst: true,
    ms: 15000,
    steps: [
      press(5200, 'notice', { type: 'open-session', id: 'freeze' }),
      press(8400, 'phone:submit', { type: 'answer', id: 'freeze', option: 0 }),
    ],
  },
  {
    id: 'autopilot',
    tab: 'Run on autopilot',
    hour: 'night',
    caption: 'Give an agent a goal and a time. It looks at the numbers, builds the next idea while you sleep, and has a pull request ready in the morning.',
    open: { settle: QUIET, view: 'automations', panel: CLOSED, automationId: 'growth', phone: 'lock', clock: '1:59' },
    ms: 19500,
    steps: [
      { at: 2400, action: { type: 'clock', time: '2:00' } },
      { at: 2500, action: { type: 'run-automation', id: 'growth', when: 'Today, 2:00 AM' } },
      { at: 5600, action: { type: 'clock', time: '2:04' } },
      { at: 11500, action: { type: 'clock', time: '7:30', hour: 'dawn' } },
      press(14600, 'notice', { type: 'open-session', id: 'new-1' }),
    ],
  },
];

/** Every scene starts from the same place, whatever was done before it. */
export const sceneState = (scene: Scene): DemoState => demoReducer(INITIAL_STATE, { type: 'set-scene', scene: scene.open });
