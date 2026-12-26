import type { DemoDiff, DemoItem, DemoState, DiffLine, ProjectId } from './demo-state';

const same = (text: string): DiffLine => ({ kind: 'same', text });
const add = (text: string): DiffLine => ({ kind: 'add', text });
const del = (text: string): DiffLine => ({ kind: 'del', text });

/** The model each agent's chip shows. */
export const DEMO_MODELS = {
  claude: ['Opus 5.6', 'Sonnet 5.6', 'Fable 5.2'],
  codex: ['GPT-6.2-Sol', 'GPT-6.1 Terra', 'GPT-6-Luna'],
  opencode: ['Big Pickle', 'Default'],
  gemini: ['Gemini 3.1 Pro', 'Gemini 3.8 Flash'],
} as const;

export const QUOTE_MENU = 'apps/web/components/chat/quote-menu.tsx';
export const MESSAGE_LIST = 'apps/web/components/chat/message-list.tsx';
const QUOTE_LIB = 'apps/web/lib/quote.ts';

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
  ],
};
/** The line the tour comments on. */
export const COMMENT_LINE = 5;

export const QUOTED = 'It works across paragraphs and inside code blocks';

export const SAY = {
  quote: 'Keep the indentation in code blocks too.',
  comment: 'Make this optional, the share page has no message box.',
  commit: 'Quote part of a reply',
  openPr: 'Open a pull request.',
  merge: 'Merge it.',
} as const;

/** What the agent does when one of these is sent. */
export const SCRIPTED: Record<string, DemoItem[] | undefined> = {
  [SAY.quote]: [
    {
      kind: 'tool', name: 'Edit', detail: QUOTE_LIB, plus: 1, minus: 1,
      diff: written(QUOTE_LIB, QUOTE_LIB_CODE.replace('/^\\s*/gm', '/^/gm')),
    },
    { kind: 'tool', name: 'Bash', detail: 'pnpm test quote' },
    { kind: 'text', text: 'Quoted code now keeps its indentation, and there is a test for it.' },
  ],
  [SAY.comment]: [
    {
      kind: 'tool', name: 'Edit', detail: MESSAGE_LIST, plus: 2, minus: 2,
      diff: { ...LIST_DIFF, lines: LIST_DIFF.lines.map((l, i) => (i === COMMENT_LINE ? add('  onQuote?: (quote: Quote) => void;') : l)) },
    },
    { kind: 'text', text: 'Done. The share page now lists messages without the quote menu.' },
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
};

export const INITIAL_STATE: DemoState = {
  view: 'chat',
  panel: { open: true, tabs: ['changes'], active: 'changes' },
  phone: 'sessions',
  activeId: 'quote',
  created: 0,
  notice: null,
  selection: null,
  quote: null,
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
          path: 'backend/src/vicoa/socket.py',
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
        { kind: 'tool', name: 'Edit', detail: MESSAGE_LIST, plus: 3, minus: 1, diff: LIST_DIFF },
        { kind: 'tool', name: 'Write', detail: QUOTE_MENU, plus: 15, minus: 0, diff: written(QUOTE_MENU, QUOTE_MENU_CODE) },
        { kind: 'tool', name: 'Bash', detail: 'pnpm test quote' },
        {
          kind: 'text',
          text: `Selecting text in a reply now opens a small menu.\n- The quote lands in the message box, with room for a comment\n- ${QUOTED}\n- All 214 tests pass\nThe menu is in [[${QUOTE_MENU}]].`,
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
        { kind: 'tool', name: 'Edit', detail: 'backend/src/vicoa/socket.py', plus: 3, minus: 1 },
      ],
      queue: [
        { kind: 'tool', name: 'Bash', detail: 'make test-unit' },
        { kind: 'tool', name: 'Grep', detail: 'powerMonitor' },
        { kind: 'tool', name: 'Edit', detail: 'apps/desktop/src/main.ts', plus: 6, minus: 0 },
        { kind: 'tool', name: 'Bash', detail: 'pnpm lint' },
        { kind: 'tool', name: 'Bash', detail: 'git push' },
        { kind: 'text', text: 'It now retries with a growing pause, and at once when the laptop wakes. Pushed to **#409**.' },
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
        { kind: 'worked', label: 'Worked for 2m 48s' },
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
    { id: 'VIC-58', project: 'vicoa', title: 'Dark mode for code blocks', status: 'backlog', priority: 1, labels: ['feature'], sessionId: null },
    { id: 'HAB-24', project: 'habit-rewards', title: 'Weekly summary email', status: 'backlog', priority: 2, labels: ['growth'], sessionId: null },
    { id: 'HAB-27', project: 'habit-rewards', title: 'Remind me before a streak ends', status: 'todo', priority: 3, labels: ['feature', 'growth'], sessionId: null },
    { id: 'VIC-55', project: 'vicoa', title: 'Keep drafts when switching sessions', status: 'todo', priority: 2, labels: ['improvement'], sessionId: null },
    { id: 'VIC-51', project: 'vicoa', title: 'Reconnect after the laptop sleeps', status: 'in_progress', priority: 4, labels: ['bug'], sessionId: 'reconnect' },
    { id: 'VIC-54', project: 'vicoa', title: 'Quote part of a reply', status: 'in_progress', priority: 3, labels: ['feature'], sessionId: 'quote' },
    { id: 'HAB-26', project: 'habit-rewards', title: 'Add streak freeze', status: 'in_progress', priority: 3, labels: ['feature'], sessionId: 'freeze' },
    { id: 'HAB-21', project: 'habit-rewards', title: 'Reward shop shows the wrong price', status: 'in_review', priority: 3, labels: ['bug'], sessionId: null },
    { id: 'VIC-47', project: 'vicoa', title: 'Speed up the first sync', status: 'done', priority: 3, labels: ['improvement'], sessionId: 'sync' },
    { id: 'HAB-19', project: 'habit-rewards', title: 'Redesign the home widget', status: 'done', priority: 2, labels: ['improvement'], sessionId: 'widget' },
  ],
  automationId: 'deps',
  automations: [
    {
      id: 'deps',
      project: 'vicoa',
      title: 'Update dependencies',
      schedule: 'Daily at 2:00 AM',
      next: 'Tomorrow, 2:00 AM',
      agent: 'claude',
      prompt: 'Update minor and patch versions, run the tests, and open a pull request with the changelog links.',
      enabled: true,
      runs: [
        { id: 'deps-1', when: 'Today, 2:00 AM', running: false },
        { id: 'deps-2', when: 'Yesterday, 2:00 AM', running: false },
      ],
    },
    {
      id: 'triage',
      project: 'vicoa',
      title: 'Sort new issues',
      schedule: 'Every hour',
      next: 'Today, 10:00 AM',
      agent: 'codex',
      prompt: 'Read the issues opened since the last run. Label each one, and answer the ones the docs already cover.',
      enabled: true,
      runs: [
        { id: 'triage-1', when: 'Today, 9:00 AM', running: false },
        { id: 'triage-2', when: 'Today, 8:00 AM', running: false },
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
      runs: [{ id: 'reviews-1', when: 'Monday, 9:00 AM', running: false }],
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
      path: 'apps/web/package.json',
      code: `{
  "name": "web",
  "scripts": {
    "dev": "next dev",
    "test": "vitest run"
  }
}`,
    },
    {
      path: 'backend/src/vicoa/socket.py',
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
    {
      path: 'README.md',
      code: `# Habit Rewards

Finish a habit, earn points, spend them on
something you like.`,
    },
  ],
};
