/** The few commands the demo's terminal answers. */
export function runDemoCommand(input: string, branch: string): string[] | 'clear' {
  const command = input.trim().replace(/\s+/g, ' ');
  if (command === '') return [];
  if (command === 'clear') return 'clear';
  if (command === 'help') return ['Try: ls, git status, git branch, pnpm test, vicoa session ls, clear'];
  if (command === 'ls') return ['README.md  package.json  src  tests'];
  if (command === 'pwd') return ['~/projects/storefront'];
  if (command === 'whoami') return ['you'];
  if (command === 'git status') {
    return [`On branch ${branch}`, 'Changes not staged for commit:', '  modified:   src/cart/total.ts', '  modified:   src/cart/total.test.ts'];
  }
  if (command === 'git branch') return [`* ${branch}`, '  main'];
  if (/^(p?npm|yarn)( run)? test/.test(command)) {
    return ['✓ auth/passkey.test.ts (12)', '✓ cart/total.test.ts (24)', '✓ search/query.test.ts (9)', 'Test Files  3 passed (3)'];
  }
  if (command === 'vicoa session ls') {
    return ['codex     fix/cart-rounding   working', 'claude    feat/passkeys       awaiting input', 'gemini    perf/search         idle'];
  }
  const name = command.split(' ')[0];
  return [`This terminal is a demo and doesn't know "${name}". Type help to see what it does.`];
}
