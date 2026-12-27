import type { DemoDiff, DemoItem, DemoPanel, DemoState, DemoWorktree, DiffLine, ProjectId } from './demo-state';

const same = (text: string): DiffLine => ({ kind: 'same', text });
const add = (text: string): DiffLine => ({ kind: 'add', text });
const del = (text: string): DiffLine => ({ kind: 'del', text });

export const DEMO_MODELS = {
  claude: ['Opus 5.6', 'Sonnet 5.6', 'Fable 5.2'],
  codex: ['GPT-6.2-Sol', 'GPT-6.1 Terra', 'GPT-6-Luna'],
  opencode: ['Big Pickle', 'Default'],
  gemini: ['Gemini 3.1 Pro', 'Gemini 3.8 Flash'],
} as const;

export const QUOTE_MENU = 'apps/web/components/chat/quote-menu.tsx';
export const MESSAGE_LIST = 'apps/web/components/chat/message-list.tsx';
const QUOTE_LIB = 'apps/web/lib/quote.ts';
const DRAFTS = 'apps/web/lib/drafts.ts';
const PACKAGE = 'apps/web/package.json';
export const PRICE_TAG = 'lib/shop/price_tag.dart';
const SOCKET = 'backend/src/vicoa/socket.py';
const DESKTOP_MAIN = 'apps/desktop/src/main.ts';
const COUPLES_PAGE = 'site/habit-tracker-for-couples.md';
const HOME_PAGE = 'site/index.md';

const COUPLES_PAGE_CODE = `# A habit tracker for two

Pick your habits together. Each of you checks
off your own, and the points go into one jar.

1. Invite your partner from Friends
2. Choose the habits you share
3. Spend the points on a reward for both`;

const HOME_PAGE_CODE = `# Habit Rewards

Finish a habit, earn points, spend them on
something you like.

- [For students](/habit-tracker-for-students)
- [For couples](/habit-tracker-for-couples)`;

const QUOTE_MENU_CODE = `export function QuoteMenu({ onQuote }: Props) {
  const selection = useTextSelection();
  if (!selection) return null;

  return (
    <Menu at={selection.end}>
      <Item onSelect={() => copy(selection.text)}>
        Copy
      </Item>
      <Item onSelect={() => onQuote(selection)}>
        Add to chat
      </Item>
    </Menu>
  );
}`;

const QUOTE_LIB_CODE = `export type Quote = {
  text: string;
  comment?: string;
};

export function toMarkdown({ text, comment }: Quote) {
  const quoted = text.replace(/^\\s*/gm, '> ');
  return comment ? \`\${quoted}\\n\\n\${comment}\` : quoted;
}`;

const MESSAGE_LIST_CODE = `import { Message } from './message';
import { QuoteMenu } from './quote-menu';

type Props = {
  messages: ChatMessage[];
  onQuote: (quote: Quote) => void;
};

export function MessageList({ messages, onQuote }: Props) {
  return (
    <ol className="space-y-4">
      {messages.map((message) => (
        <Message key={message.id} message={message} />
      ))}
      <QuoteMenu onQuote={onQuote} />
    </ol>
  );
}`;

const written = (path: string, code: string): DemoDiff => ({ path, isNew: true, lines: code.split('\n').map(add) });

const LIST_DIFF: DemoDiff = {
  path: MESSAGE_LIST,
  lines: [
    same("import { Message } from './message';"),
    add("import { QuoteMenu } from './quote-menu';"),
    same(''),
    same('type Props = {'),
    same('  messages: ChatMessage[];'),
    add('  onQuote: (quote: Quote) => void;'),
    same('};'),
    same(''),
    del('export function MessageList({ messages }: Props) {'),
    add('export function MessageList({ messages, onQuote }: Props) {'),
    same('  return ('),
    same('    <ol className="space-y-4">'),
    same('      {messages.map((message) => ('),
    same('        <Message key={message.id} message={message} />'),
    same('      ))}'),
    add('      <QuoteMenu onQuote={onQuote} />'),
    same('    </ol>'),
    same('  );'),
    same('}'),
  ],
};
export const COMMENT_LINE = 5;

const replaced = (diff: DemoDiff, lines: Record<number, string>): DemoDiff => ({
  ...diff,
  lines: diff.lines.map((line, i) => (lines[i] ? add(lines[i]) : line)),
});

const PRICE_TAG_DIFF: DemoDiff = {
  path: PRICE_TAG,
  lines: [
    same('class PriceTag extends StatelessWidget {'),
    del('  const PriceTag(this.price);'),
    add('  const PriceTag(this.reward);'),
    same(''),
    del('  final int price;'),
    add('  final Reward reward;'),
    same(''),
    same('  @override'),
    same('  Widget build(BuildContext context) {'),
    del("    return Text('$price points');"),
    add('    final sale = context.watch<Shop>().saleOn(reward);'),
    add('    return Row(children: ['),
    add('      if (sale != null) CrossedOut(reward.price),'),
    add("      Text('${sale?.price ?? reward.price} points'),"),
    add('    ]);'),
    same('  }'),
    same('}'),
  ],
};

const withSaleEnd = (widget: string): DemoDiff => ({
  ...PRICE_TAG_DIFF,
  lines: [...PRICE_TAG_DIFF.lines.slice(0, 13), add(`      if (sale != null) ${widget},`), ...PRICE_TAG_DIFF.lines.slice(13)],
});

export const QUOTED = 'It works across paragraphs and inside code blocks';

export const SAY = {
  quote: 'Keep the indentation there too.',
  comment: 'Make this optional for the share page.',
  review: 'Two small things before this merges.',
  commit: 'Quote part of a reply',
  openPr: 'Open a pull request.',
  merge: 'Merge it.',
  maya: 'The shop still shows the full price during a sale. Show the sale price, with the old one crossed out.',
  saleEnds: 'Show when the sale ends too.',
  countdown: 'As a countdown, like on the streak card.',
} as const;

const DRAFTS_TASK = 'Keep drafts when switching sessions';
const GROWTH_PROMPT =
  'Look at yesterday’s searches, sign-ups and store reviews. Pick the one thing most likely to bring in more people, build it, and open a pull request.';

export const SCRIPTED: Record<string, DemoItem[] | undefined> = {
  [SAY.quote]: [
    {
      kind: 'tool', name: 'Edit', detail: QUOTE_LIB, plus: 1, minus: 1,
      diff: written(QUOTE_LIB, QUOTE_LIB_CODE.replace('/^\\s*/gm', '/^/gm')),
    },
    { kind: 'tool', name: 'Bash', detail: 'pnpm test quote' },
    { kind: 'text', text: 'Done. Quoted code keeps its indentation, with a test for it.' },
  ],
  [SAY.review]: [
    {
      kind: 'tool', name: 'Edit', detail: QUOTE_LIB, plus: 1, minus: 1,
      diff: written(QUOTE_LIB, QUOTE_LIB_CODE.replace('/^\\s*/gm', '/^/gm')),
    },
    {
      kind: 'tool', name: 'Edit', detail: MESSAGE_LIST, plus: 2, minus: 2,
      diff: replaced(LIST_DIFF, { 5: '  onQuote?: (quote: Quote) => void;', 15: '      {onQuote && <QuoteMenu onQuote={onQuote} />}' }),
    },
    { kind: 'tool', name: 'Bash', detail: 'pnpm test quote' },
    { kind: 'text', text: 'Both are done:\n- Quoted code keeps its indentation, with a test for it\n- The share page lists messages without the quote menu' },
  ],
  [SAY.openPr]: [
    { kind: 'tool', name: 'Bash', detail: 'git push -u origin quote-replies' },
    { kind: 'tool', name: 'Bash', detail: 'gh pr create --fill', pr: { number: 412, title: 'Quote part of a reply', state: 'open' } },
    { kind: 'text', text: 'Pull request **#412** is open, and its checks pass.' },
  ],
  [SAY.merge]: [
    { kind: 'tool', name: 'Bash', detail: 'gh pr merge 412 --squash', pr: { number: 412, title: 'Quote part of a reply', state: 'merged' } },
    { kind: 'text', text: 'Merged into main.' },
  ],
  [DRAFTS_TASK]: [
    { kind: 'tool', name: 'Grep', detail: 'draft' },
    {
      kind: 'tool', name: 'Write', detail: DRAFTS, plus: 7, minus: 0,
      diff: written(DRAFTS, `const drafts = new Map<string, string>();

export function saveDraft(session: string, text: string) {
  if (text) drafts.set(session, text);
  else drafts.delete(session);
}
export const draftOf = (session: string) => drafts.get(session) ?? '';`),
    },
    { kind: 'tool', name: 'Bash', detail: 'pnpm test drafts' },
    { kind: 'text', text: 'What you were typing now waits in each session until you come back. The change is in [[apps/web/lib/drafts.ts]], and all 216 tests pass.' },
  ],
  [SAY.maya]: [
    { kind: 'tool', name: 'Read', detail: PRICE_TAG },
    { kind: 'tool', name: 'Edit', detail: PRICE_TAG, plus: 7, minus: 3, diff: PRICE_TAG_DIFF },
    { kind: 'text', text: 'The tag now follows the sale, with the old price crossed out next to it.' },
  ],
  [SAY.saleEnds]: [
    { kind: 'tool', name: 'Edit', detail: PRICE_TAG, plus: 1, minus: 0, diff: withSaleEnd("Text('Ends ${sale.endsAt}')") },
    { kind: 'text', text: 'The tag says when the sale ends.' },
  ],
  [SAY.countdown]: [
    { kind: 'tool', name: 'Read', detail: 'lib/streaks/streak_card.dart' },
    { kind: 'tool', name: 'Edit', detail: PRICE_TAG, plus: 1, minus: 1, diff: withSaleEnd('Countdown(sale.endsAt)') },
    { kind: 'text', text: 'It counts down now, the same way the streak card does. All 98 tests pass.' },
  ],
  [GROWTH_PROMPT]: [
    { kind: 'tool', name: 'Read', detail: 'growth/searches.csv' },
    { kind: 'tool', name: 'Write', detail: COUPLES_PAGE, plus: 8, minus: 0, diff: written(COUPLES_PAGE, COUPLES_PAGE_CODE) },
    {
      kind: 'tool', name: 'Edit', detail: HOME_PAGE, plus: 1, minus: 0,
      diff: {
        path: HOME_PAGE,
        lines: HOME_PAGE_CODE.split('\n').map((line, i, all) => (i === all.length - 1 ? add(line) : same(line))),
      },
    },
    { kind: 'tool', name: 'Bash', detail: 'gh pr create --fill', pr: { number: 93, title: 'A page for couples', state: 'open' } },
    {
      kind: 'text',
      text: 'People keep searching for **habit tracker for couples**, and we had no page for it. I wrote one and linked it from the home page. Pull request **#93** is ready for you.',
    },
  ],
};

export const PANELS = {
  'quote-replies': {
    open: true,
    tabs: ['terminal:dev', 'changes'],
    active: 'terminal:dev',
    below: { tabs: ['terminal:test', 'terminal'], active: 'terminal:test' },
  },
  'fix-reconnect': { open: true, tabs: ['changes', `file:${SOCKET}`, 'terminal'], active: 'changes' },
  'streak-freeze': { open: true, tabs: ['tasks', 'changes', 'terminal'], active: 'tasks' },
} satisfies Record<string, DemoPanel>;

export const INITIAL_STATE: DemoState = {
  view: 'chat',
  panel: PANELS['quote-replies'],
  panels: PANELS,
  phone: 'sessions',
  activeId: 'quote',
  createdCount: 0,
  notice: null,
  clock: '9:41',
  hour: null,
  taskId: null,
  pickingAssignee: false,
  selection: null,
  quotes: [],
  typing: null,
  prCard: null,
  worktrees: [
    { id: 'quote-replies', project: 'vicoa', branch: 'quote-replies', pr: null, commits: [], diffs: [written(QUOTE_LIB, QUOTE_LIB_CODE)] },
    {
      id: 'fix-reconnect',
      project: 'vicoa',
      branch: 'fix-reconnect',
      pr: { number: 409, title: 'Reconnect after the laptop sleeps', state: 'open' },
      commits: ['Reconnect when the network is back'],
      diffs: [
        {
          path: SOCKET,
          lines: [
            same('    async def run(self) -> None:'),
            del('        await self.connect()'),
            add('        async for attempt in backoff(limit=30):'),
            add('            if await self.connect():'),
            add('                attempt.reset()'),
            same('            await self.closed.wait()'),
          ],
        },
      ],
    },
    {
      id: 'faster-sync',
      project: 'vicoa',
      branch: 'faster-sync',
      pr: { number: 398, title: 'Speed up the first sync', state: 'merged' },
      commits: ['Load the newest messages first'],
      diffs: [],
    },
    {
      id: 'streak-freeze',
      project: 'habit-rewards',
      branch: 'streak-freeze',
      pr: null,
      commits: [],
      diffs: [
        {
          path: 'lib/streaks/freeze.dart',
          isNew: true,
          lines: [
            add('class StreakFreeze {'),
            add('  const StreakFreeze({required this.price});'),
            add(''),
            add('  final int price;'),
            add(''),
            add('  bool canBuy(int points) => points >= price;'),
            add('}'),
          ],
        },
        {
          path: 'lib/shop/shop_page.dart',
          lines: [
            same('      children: ['),
            same('        for (final reward in rewards) RewardTile(reward),'),
            add('        FreezeTile(owned: wallet.freezes),'),
            same('      ],'),
          ],
        },
      ],
    },
    {
      id: 'home-widget',
      project: 'habit-rewards',
      branch: 'home-widget',
      pr: { number: 88, title: 'Redesign the home widget', state: 'merged' },
      commits: ['Show today at a glance'],
      diffs: [],
    },
  ],
  sessions: [
    {
      id: 'quote',
      title: 'Quote part of a reply',
      agent: 'claude',
      worktree: 'quote-replies',
      status: 'working',
      time: 'now',
      items: [
        { kind: 'user', text: 'Let people quote part of a reply. Select some text, a small menu opens, and the quote lands in the message box.' },
        { kind: 'text', text: 'I will look at how messages are drawn first, then add the menu next to the list.' },
        { kind: 'tool', name: 'Read', detail: MESSAGE_LIST },
        { kind: 'tool', name: 'Write', detail: QUOTE_LIB, plus: 9, minus: 0 },
      ],
      queue: [
        { kind: 'tool', name: 'Edit', detail: MESSAGE_LIST, plus: 4, minus: 1, diff: LIST_DIFF },
        { kind: 'tool', name: 'Write', detail: QUOTE_MENU, plus: 15, minus: 0, diff: written(QUOTE_MENU, QUOTE_MENU_CODE) },
        { kind: 'tool', name: 'Bash', detail: 'pnpm test quote' },
        {
          kind: 'text',
          text: `Selecting text in a reply now opens a small menu.\n- The quote lands in the message box, with room for a comment\n- ${QUOTED}\n- All 214 tests pass\nThe menu is in [[${QUOTE_MENU}]], and [[${MESSAGE_LIST}]] draws it.`,
        },
      ],
      afterAnswer: [],
    },
    {
      id: 'quote-review',
      title: 'Review the quote menu',
      agent: 'codex',
      worktree: 'quote-replies',
      status: 'unread',
      time: '4m',
      items: [
        { kind: 'user', text: 'Review the changes in this worktree.' },
        { kind: 'worked', label: 'Worked for 1m 20s' },
        { kind: 'text', text: `One thing to fix before this merges: **the share page has no message box**, so [[${MESSAGE_LIST}]] should not require \`onQuote\`.\nThe rest looks good.` },
      ],
      queue: [],
      afterAnswer: [],
    },
    {
      id: 'reconnect',
      title: 'Reconnect after sleep',
      agent: 'opencode',
      worktree: 'fix-reconnect',
      status: 'working',
      time: 'now',
      items: [
        { kind: 'user', text: 'The app stays offline after the laptop sleeps. Reconnect by itself.' },
        { kind: 'text', text: 'The socket gives up after three tries, and nothing starts it again on wake.' },
        { kind: 'tool', name: 'Edit', detail: SOCKET, plus: 3, minus: 1 },
      ],
      queue: [
        { kind: 'tool', name: 'Bash', detail: 'make test-unit' },
        { kind: 'text', text: 'That covers a dropped network. Now for the laptop waking up.' },
        { kind: 'tool', name: 'Grep', detail: 'powerMonitor' },
        { kind: 'tool', name: 'Read', detail: DESKTOP_MAIN },
        {
          kind: 'tool', name: 'Edit', detail: DESKTOP_MAIN, plus: 5, minus: 0,
          diff: {
            path: DESKTOP_MAIN,
            lines: [
              same('app.whenReady().then(() => {'),
              same('  const window = openWindow();'),
              add(''),
              add("  powerMonitor.on('resume', () => {"),
              add('    daemon.reconnect();'),
              add("    window.webContents.send('back-online');"),
              add('  });'),
              same('});'),
            ],
          },
        },
        { kind: 'tool', name: 'Bash', detail: 'pnpm lint' },
        { kind: 'text', text: 'It now retries with a growing pause, and at once when the laptop wakes. Both changes are ready for you to look at.' },
      ],
      afterAnswer: [],
    },
    {
      id: 'sync',
      title: 'Speed up the first sync',
      agent: 'codex',
      worktree: 'faster-sync',
      status: 'idle',
      time: '3h',
      items: [
        { kind: 'user', text: 'The first sync takes too long on a new phone. Find the slowest part.' },
        { kind: 'worked', label: 'Worked for 6m 12s' },
        { kind: 'text', text: 'It loaded every message before showing a session. The newest 50 come first now, and older ones load as you scroll. **#398** is merged.' },
      ],
      queue: [],
      afterAnswer: [],
    },
    {
      id: 'freeze',
      title: 'Add streak freeze',
      agent: 'claude',
      worktree: 'streak-freeze',
      status: 'needs-you',
      time: '2m',
      items: [
        { kind: 'user', text: 'Add a streak freeze people can buy with points.' },
        { kind: 'tool', name: 'Write', detail: 'lib/streaks/freeze.dart', plus: 7, minus: 0 },
        { kind: 'tool', name: 'Edit', detail: 'lib/shop/shop_page.dart', plus: 1, minus: 0 },
        { kind: 'text', text: 'The freeze is in the shop and in the wallet. One thing to decide before I wire up missed days:' },
        {
          kind: 'question',
          answer: null,
          question: {
            prompt: 'What should happen when someone misses a day with a freeze left?',
            options: [
              { label: 'Use it automatically', description: 'The streak carries on, with a note the next morning' },
              { label: 'Ask first', description: 'A notification offers to spend it before midnight' },
            ],
          },
        },
      ],
      queue: [],
      afterAnswer: [
        { kind: 'tool', name: 'Edit', detail: 'lib/streaks/streak.dart', plus: 12, minus: 3 },
        { kind: 'tool', name: 'Bash', detail: 'flutter test' },
        { kind: 'text', text: 'Done. Missed days now follow that rule, and all 96 tests pass.' },
      ],
    },
    {
      id: 'widget',
      title: 'Redesign the home widget',
      agent: 'gemini',
      worktree: 'home-widget',
      status: 'idle',
      time: '1d',
      items: [
        { kind: 'user', text: 'Make the home screen widget readable at a glance.' },
        { kind: 'worked', label: 'Worked for 9m 5s' },
        { kind: 'text', text: 'The widget shows today’s habits and the current streak, in all three sizes. **#88** is merged.' },
      ],
      queue: [],
      afterAnswer: [],
    },
  ],
  tasks: [
    {
      id: 'VIC-58', project: 'vicoa', title: 'Dark mode for code blocks', status: 'backlog', priority: 1, labels: ['feature'],
      text: 'Code in a reply stays light when the rest of the app is dark.',
      assignee: null, sessionId: null, events: [],
    },
    {
      id: 'HAB-24', project: 'habit-rewards', title: 'Weekly summary email', status: 'backlog', priority: 2, labels: ['growth'],
      text: 'On Sunday evening, send the week’s habits, the points earned, and the longest streak.',
      assignee: 'maya', sessionId: null, events: [],
    },
    {
      id: 'VIC-55', project: 'vicoa', title: DRAFTS_TASK, status: 'todo', priority: 3, labels: ['improvement'], branch: 'keep-drafts',
      text: 'Type a message, open another session, and come back: the message box is empty. It should still hold what you typed.',
      assignee: null, sessionId: null,
      events: [{ kind: 'comment', from: 'nick', text: 'Lost a long prompt to this today.', time: '2h', likes: ['maya'] }],
    },
    {
      id: 'HAB-21', project: 'habit-rewards', title: 'Reward shop shows the wrong price', status: 'todo', priority: 4, labels: ['bug'], branch: 'sale-price',
      text: 'During a sale the shop lists the full price, and the sale price only shows up once you buy.',
      assignee: 'nick', sessionId: null,
      events: [{ kind: 'comment', from: 'nick', text: 'Two people wrote in about it this morning.', time: '20m', likes: [] }],
    },
    {
      id: 'HAB-27', project: 'habit-rewards', title: 'Remind me before a streak ends', status: 'todo', priority: 2, labels: ['feature', 'growth'],
      text: 'One notification at 8 PM when a streak would end at midnight.',
      assignee: null, sessionId: null, events: [],
    },
    {
      id: 'VIC-51', project: 'vicoa', title: 'Reconnect after the laptop sleeps', status: 'in_progress', priority: 4, labels: ['bug'],
      text: 'The app stays offline after the laptop wakes, until you restart it.',
      assignee: 'opencode', sessionId: 'reconnect', events: [{ kind: 'session', sessionId: 'reconnect' }],
    },
    {
      id: 'VIC-54', project: 'vicoa', title: 'Quote part of a reply', status: 'in_progress', priority: 3, labels: ['feature'],
      text: 'Select some text in a reply and answer just that part.',
      assignee: 'claude', sessionId: 'quote', events: [{ kind: 'session', sessionId: 'quote' }],
    },
    {
      id: 'HAB-26', project: 'habit-rewards', title: 'Add streak freeze', status: 'in_progress', priority: 3, labels: ['feature'],
      text: 'Let people buy a freeze with points, so one missed day doesn’t end a long streak.',
      assignee: 'claude', sessionId: 'freeze', events: [{ kind: 'session', sessionId: 'freeze' }],
    },
    {
      id: 'VIC-52', project: 'vicoa', title: 'Copy a link to a message', status: 'in_review', priority: 2, labels: ['feature'],
      text: 'A link that opens the session at that message.',
      assignee: 'maya', sessionId: null, events: [],
    },
    {
      id: 'VIC-47', project: 'vicoa', title: 'Speed up the first sync', status: 'done', priority: 3, labels: ['improvement'],
      text: 'The first sync on a new phone takes too long.',
      assignee: 'codex', sessionId: 'sync', events: [{ kind: 'session', sessionId: 'sync' }],
    },
    {
      id: 'HAB-19', project: 'habit-rewards', title: 'Redesign the home widget', status: 'done', priority: 2, labels: ['improvement'],
      text: 'Make the widget readable at a glance.',
      assignee: 'gemini', sessionId: 'widget', events: [{ kind: 'session', sessionId: 'widget' }],
    },
  ],
  automationId: 'growth',
  automations: [
    {
      id: 'next-task',
      project: 'vicoa',
      title: 'Build the next task',
      schedule: 'Weekdays at 11:00 PM',
      next: 'Today, 11:00 PM',
      agent: 'codex',
      prompt: 'Take the most urgent task nobody has started. Build it in a new worktree, run the tests, and open a pull request.',
      enabled: true,
      runs: [
        { id: 'next-task-1', when: 'Jan 14, 11:00 PM', running: false },
        { id: 'next-task-2', when: 'Jan 13, 11:00 PM', running: false },
      ],
    },
    {
      id: 'triage',
      project: 'vicoa',
      title: 'Sort new issues',
      schedule: 'Every hour',
      next: 'On the hour',
      agent: 'codex',
      prompt: 'Read the issues opened since the last run. Label each one, and answer the ones the docs already cover.',
      enabled: true,
      runs: [
        { id: 'triage-1', when: 'Jan 15, 1:00 AM', running: false },
        { id: 'triage-2', when: 'Jan 15, 12:00 AM', running: false },
      ],
    },
    {
      id: 'growth',
      project: 'habit-rewards',
      title: 'Ship one growth idea',
      branch: 'growth-jan-15',
      schedule: 'Daily at 2:00 AM',
      next: 'Tomorrow, 2:00 AM',
      agent: 'claude',
      prompt: GROWTH_PROMPT,
      enabled: true,
      runs: [
        { id: 'growth-1', when: 'Jan 14, 2:00 AM', running: false },
        { id: 'growth-2', when: 'Jan 13, 2:00 AM', running: false },
      ],
    },
    {
      id: 'reviews',
      project: 'habit-rewards',
      title: 'Read new store reviews',
      schedule: 'Weekly on Mon at 9:00 AM',
      next: 'Monday, 9:00 AM',
      agent: 'opencode',
      prompt: 'Read this week’s store reviews. Group the complaints, and open a task for each new bug.',
      enabled: false,
      runs: [{ id: 'reviews-1', when: 'Jan 12, 9:00 AM', running: false }],
    },
  ],
};

export type DemoFile = { path: string; code: string };

export const DEMO_FILES: Record<ProjectId, DemoFile[]> = {
  vicoa: [
    { path: MESSAGE_LIST, code: MESSAGE_LIST_CODE },
    { path: QUOTE_MENU, code: QUOTE_MENU_CODE },
    { path: QUOTE_LIB, code: QUOTE_LIB_CODE },
    {
      path: PACKAGE,
      code: `{
  "name": "web",
  "scripts": {
    "dev": "next dev",
    "test": "vitest run"
  },
  "dependencies": {
    "next": "15.5.7",
    "react": "19.1.2",
    "swr": "2.3.6"
  }
}`,
    },
    {
      path: SOCKET,
      code: `class Socket:
    async def run(self) -> None:
        async for attempt in backoff(limit=30):
            if await self.connect():
                attempt.reset()
            await self.closed.wait()`,
    },
    {
      path: 'README.md',
      code: `# Vicoa

Run a team of coding agents from anywhere.

## Development

pnpm install
pnpm dev`,
    },
  ],
  'habit-rewards': [
    {
      path: 'lib/streaks/freeze.dart',
      code: `class StreakFreeze {
  const StreakFreeze({required this.price});

  final int price;

  bool canBuy(int points) => points >= price;
}`,
    },
    {
      path: 'lib/streaks/streak.dart',
      code: `class Streak {
  const Streak({required this.days, required this.lastDone});

  final int days;
  final DateTime lastDone;

  bool isAlive(DateTime today) {
    return today.difference(lastDone).inDays <= 1;
  }
}`,
    },
    {
      path: PRICE_TAG,
      code: PRICE_TAG_DIFF.lines.filter((l) => l.kind !== 'del').map((l) => l.text).join('\n'),
    },
    {
      path: 'lib/shop/shop_page.dart',
      code: `class ShopPage extends StatelessWidget {
  @override
  Widget build(BuildContext context) {
    return ListView(
      children: [
        for (final reward in rewards) RewardTile(reward),
        FreezeTile(owned: wallet.freezes),
      ],
    );
  }
}`,
    },
    { path: COUPLES_PAGE, code: COUPLES_PAGE_CODE },
    { path: HOME_PAGE, code: HOME_PAGE_CODE },
    {
      path: 'README.md',
      code: `# Habit Rewards

Finish a habit, earn points, spend them on
something you like.`,
    },
  ],
};

export function fileLines({ project, diffs }: DemoWorktree, path: string): DiffLine[] {
  const code = DEMO_FILES[project].find((f) => f.path === path)?.code.split('\n') ?? [];
  const lines = diffs.find((d) => d.path === path)?.lines;
  if (!lines) return code.map(same);
  const now = lines.filter((l) => l.kind !== 'del').map((l) => l.text);
  const at = code.findIndex((_, i) => now.every((text, j) => code[i + j] === text));
  return at < 0 ? lines : [...code.slice(0, at).map(same), ...lines, ...code.slice(at + now.length).map(same)];
}
