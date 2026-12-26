import { AGENT_NAMES, type DemoState, type DemoWorktree } from './demo-state';

const STATUS = { working: 'working', 'needs-you': 'awaiting input', unread: 'awaiting input', idle: 'idle' } as const;

/** The few commands the demo's terminal answers. */
export function runDemoCommand(input: string, worktree: DemoWorktree, state: DemoState): string[] | 'clear' {
  const command = input.trim().replace(/\s+/g, ' ');
  if (command === '') return [];
  if (command === 'clear') return 'clear';
  if (command === 'help') return ['Try: ls, git status, git branch, pnpm test, vicoa session ls, clear'];
  if (command === 'ls') return ['README.md  apps  backend'];
  if (command === 'pwd') return [`~/${worktree.project}/${worktree.branch}`];
  if (command === 'whoami') return ['nick'];
  if (command === 'git status') {
    return worktree.diffs.length === 0
      ? [`On branch ${worktree.branch}`, 'nothing to commit, working tree clean']
      : [`On branch ${worktree.branch}`, ...worktree.diffs.map((d) => `  ${d.isNew ? 'new file' : 'modified'}:   ${d.path}`)];
  }
  if (command === 'git branch') return [`* ${worktree.branch}`, '  main'];
  if (/^(p?npm|yarn)( run)? test/.test(command)) {
    return ['✓ lib/quote.test.ts (9)', '✓ chat/message-list.test.tsx (24)', '✓ chat/quote-menu.test.tsx (12)', 'Test Files  3 passed (3)'];
  }
  if (command === 'vicoa session ls') {
    return state.sessions.map((s) => `${AGENT_NAMES[s.agent].padEnd(12)} ${s.title.padEnd(26)} ${STATUS[s.status]}`);
  }
  const name = command.split(' ')[0];
  return [`This terminal is a demo and doesn't know "${name}". Type help to see what it does.`];
}
