import { MESSAGE_LIST, PRICE_TAG, QUOTE_MENU } from './demo-content';
import { AGENT_NAMES, baseName, type DemoState, type DemoWorktree, type PanelTab, type ProjectId } from './demo-state';

const STATUS = { working: 'working', 'needs-you': 'awaiting input', unread: 'awaiting input', idle: 'idle' } as const;

const WATCHING = 'PASS  Waiting for file changes';

const LISTED: Record<ProjectId, string> = { vicoa: 'README.md  apps  backend', 'habit-rewards': 'README.md  lib  site  test' };
const TESTED: Record<ProjectId, string[]> = {
  vicoa: ['✓ lib/quote.test.ts (9)', '✓ chat/message-list.test.tsx (24)', '✓ chat/quote-menu.test.tsx (12)', 'Test Files  3 passed (3)'],
  'habit-rewards': ['✓ streaks/freeze_test.dart (6)', '✓ shop/price_tag_test.dart (8)', '✓ shop/shop_page_test.dart (11)', 'All 98 tests passed!'],
};

type Running = {
  command: string;
  start: string[];
  edited: Record<string, string[]>;
  /** It has finished, and the prompt is back. */
  over?: boolean;
};

/** What runs in a terminal of the demo, and prints more as its worktree's files change. */
const RUNNING: Partial<Record<PanelTab, Running>> = {
  'terminal:shop': { command: 'flutter test', start: [], edited: { [PRICE_TAG]: TESTED['habit-rewards'] }, over: true },
  'terminal:dev': {
    command: 'pnpm dev',
    start: ['▲ Next.js 15.5.7 (Turbopack)', '- Local:  http://localhost:3000', '✓ Ready in 1.2s', 'GET /dashboard 200 in 96ms'],
    edited: {
      [MESSAGE_LIST]: ['✓ Compiled in 62ms', 'GET /dashboard 200 in 41ms'],
      [QUOTE_MENU]: ['✓ Compiled in 58ms', 'GET /dashboard 200 in 39ms'],
    },
  },
  'terminal:test': {
    command: 'pnpm test --watch',
    start: ['✓ lib/quote.test.ts (9)', WATCHING],
    edited: {
      [MESSAGE_LIST]: [`RERUN  ${baseName(MESSAGE_LIST)}`, '✓ chat/message-list.test.tsx (24)', WATCHING],
      [QUOTE_MENU]: [`RERUN  ${baseName(QUOTE_MENU)}`, '✓ chat/quote-menu.test.tsx (12)', '✓ chat/message-list.test.tsx (24)', WATCHING],
    },
  },
};

/** `start` is how many of the lines were there from the beginning. */
export function runningIn(tab: PanelTab, { diffs, commits }: DemoWorktree): { command: string; lines: string[]; start: number; over: boolean } | null {
  const running = RUNNING[tab];
  if (!running) return null;
  const more = Object.entries(running.edited).filter(([path]) => commits.length > 0 || diffs.some((d) => d.path === path));
  return { command: running.command, lines: [...running.start, ...more.flatMap(([, lines]) => lines)], start: running.start.length, over: running.over ?? false };
}

/** The few commands the demo's terminal answers. */
export function runDemoCommand(input: string, worktree: DemoWorktree, state: DemoState): string[] | 'clear' {
  const command = input.trim().replace(/\s+/g, ' ');
  if (command === '') return [];
  if (command === 'clear') return 'clear';
  if (command === 'help') return [`Try: ls, git status, git branch, ${worktree.project === 'vicoa' ? 'pnpm' : 'flutter'} test, vicoa session ls, clear`];
  if (command === 'ls') return [LISTED[worktree.project]];
  if (command === 'pwd') return [`~/${worktree.project}/${worktree.branch}`];
  if (command === 'whoami') return ['nick'];
  if (command === 'git status') {
    return worktree.diffs.length === 0
      ? [`On branch ${worktree.branch}`, 'nothing to commit, working tree clean']
      : [`On branch ${worktree.branch}`, ...worktree.diffs.map((d) => `  ${d.isNew ? 'new file' : 'modified'}:   ${d.path}`)];
  }
  if (command === 'git branch') return [`* ${worktree.branch}`, '  main'];
  if (/^(p?npm|yarn|flutter)( run)? test/.test(command)) return TESTED[worktree.project];
  if (command === 'vicoa session ls') {
    return state.sessions.map((s) => `${AGENT_NAMES[s.agent].padEnd(12)} ${s.title.padEnd(26)} ${STATUS[s.status]}`);
  }
  const name = command.split(' ')[0];
  return [`This terminal is a demo and doesn't know "${name}". Type help to see what it does.`];
}
