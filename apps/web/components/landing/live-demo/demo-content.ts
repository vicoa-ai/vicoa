import type { DemoDiff, DemoState, DiffLine } from './demo-state';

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

const CART_TEST: DemoDiff = {
  path: 'src/cart/total.test.ts',
  lines: [
    add("it('rounds once, after the discount', () => {"),
    add('  const items = ['),
    add('    { price: 19.99, qty: 1 },'),
    add('    { price: 4.35, qty: 2 },'),
    add('  ];'),
    add('  expect(cartTotal(items, 0.15)).toBe(24.39);'),
    add('});'),
  ],
};

const REFUND: DemoDiff = {
  path: 'src/orders/refund.ts',
  lines: [
    same('export function refundTotal(order) {'),
    del('  return round(sum(order.lines) * order.rate);'),
    add('  return cartTotal(order.items, order.discount);'),
    same('}'),
  ],
};

export const INITIAL_STATE: DemoState = {
  view: 'chat',
  panel: 'changes',
  phone: 'sessions',
  activeId: 'cart',
  created: 0,
  notice: null,
  typing: null,
  sessions: [
    {
      id: 'cart',
      title: 'Fix cart total rounding',
      agent: 'codex',
      workspace: 'storefront',
      branch: 'fix/cart-rounding',
      status: 'working',
      time: 'now',
      items: [
        { kind: 'user', text: 'Cart totals are off by a cent when a discount applies. Find out why and add a test.' },
        { kind: 'text', text: 'Each line is rounded before the discount is applied, so the error adds up. I will keep amounts in cents and round once at the end.' },
        { kind: 'tool', name: 'Read', detail: 'src/cart/total.ts' },
        { kind: 'tool', name: 'Edit', detail: 'src/cart/total.ts', plus: 4, minus: 3 },
      ],
      queue: [
        { kind: 'tool', name: 'Edit', detail: 'src/cart/total.test.ts', plus: 7, minus: 0, diff: CART_TEST },
        { kind: 'tool', name: 'Bash', detail: 'pnpm test cart' },
        { kind: 'text', text: 'Fixed. Totals now stay in cents until the last step, and the new test covers a 15% discount over three items. All 24 cart tests pass.' },
      ],
      afterAnswer: [],
      diffs: [
        {
          path: 'src/cart/total.ts',
          lines: [
            same('export function cartTotal(items, discount) {'),
            del('  const lines = items.map((i) => round(i.price * i.qty));'),
            del('  const sum = lines.reduce((a, b) => a + b, 0);'),
            del('  return round(sum * (1 - discount));'),
            add('  const cents = items.reduce('),
            add('    (sum, i) => sum + toCents(i.price) * i.qty, 0,'),
            add('  );'),
            add('  return fromCents(Math.round(cents * (1 - discount)));'),
            same('}'),
          ],
        },
      ],
      followUp: {
        prompt: 'Refunds round the same way. Fix those too, then open a pull request.',
        items: [
          { kind: 'tool', name: 'Edit', detail: 'src/orders/refund.ts', plus: 1, minus: 1, diff: REFUND },
          { kind: 'tool', name: 'Bash', detail: 'pnpm test cart orders' },
          { kind: 'tool', name: 'Bash', detail: 'gh pr create --fill' },
          { kind: 'text', text: 'Refunds now go through the same function as the cart, so the two can no longer disagree. All 41 tests pass, and pull request 128 is open for your review.' },
        ],
      },
    },
    {
      id: 'passkeys',
      title: 'Add passkey sign-in',
      agent: 'claude',
      workspace: 'storefront',
      branch: 'feat/passkeys',
      status: 'needs-you',
      time: '2m',
      items: [
        { kind: 'user', text: 'Add passkey sign-in next to the email form.' },
        { kind: 'worked', label: 'Worked for 1m 48s' },
        { kind: 'text', text: 'Registration and sign-in both work locally. One decision before I wire up the button:' },
        {
          kind: 'question',
          answer: null,
          question: {
            prompt: 'What should happen to accounts that already have a password?',
            options: [
              { label: 'Keep both', description: 'Passkey is offered, the password still works' },
              { label: 'Ask to switch', description: 'Prompt once after the next sign-in' },
              { label: 'Passkey only', description: 'Turn the password off once a passkey is added' },
            ],
          },
        },
      ],
      queue: [],
      afterAnswer: [
        { kind: 'text', text: 'Got it. Wiring that up now.' },
        { kind: 'tool', name: 'Edit', detail: 'src/auth/sign-in-form.tsx', plus: 21, minus: 4 },
        { kind: 'tool', name: 'Bash', detail: 'pnpm test auth' },
        { kind: 'text', text: 'Done. The passkey button sits under the email form and all 31 auth tests pass. The branch is ready for your review.' },
      ],
      diffs: [
        {
          path: 'src/auth/passkey.ts',
          lines: [
            add("import { startRegistration } from '@simplewebauthn/browser';"),
            add(''),
            add('export async function addPasskey(user: User) {'),
            add('  const options = await api.passkeyOptions(user.id);'),
            add('  const credential = await startRegistration(options);'),
            add('  return api.savePasskey(user.id, credential);'),
            add('}'),
          ],
        },
        {
          path: 'src/auth/sign-in-form.tsx',
          lines: [
            same('      <EmailField />'),
            del('      <SubmitButton />'),
            add('      <SubmitButton label="Continue with email" />'),
            add('      <PasskeyButton onSignIn={signInWithPasskey} />'),
            same('    </form>'),
          ],
        },
      ],
    },
    {
      id: 'search',
      title: 'Speed up product search',
      agent: 'gemini',
      workspace: 'storefront',
      branch: 'perf/search',
      status: 'idle',
      time: '12m',
      items: [
        { kind: 'user', text: 'Product search takes over a second. Profile it and fix the slowest part.' },
        { kind: 'worked', label: 'Worked for 6m 12s' },
        { kind: 'text', text: 'The query scanned every product on each keystroke. With a trigram index and a 150 ms debounce, the slowest search went from 1.2 s to 38 ms.' },
      ],
      queue: [],
      afterAnswer: [],
      diffs: [
        {
          path: 'db/migrations/0042_search_index.sql',
          lines: [
            add('CREATE INDEX CONCURRENTLY products_name_trgm'),
            add('  ON products USING gin (name gin_trgm_ops);'),
          ],
        },
      ],
    },
    {
      id: 'docs',
      title: 'Write the API reference',
      agent: 'opencode',
      workspace: 'api',
      branch: 'docs/reference',
      status: 'working',
      time: 'now',
      items: [
        { kind: 'user', text: 'Document every public endpoint, with one curl example each.' },
        { kind: 'text', text: 'There are 18 public endpoints. I am working through them in the order the router lists them.' },
        { kind: 'tool', name: 'Grep', detail: 'router.(get|post|patch|delete)' },
      ],
      queue: [
        { kind: 'tool', name: 'Edit', detail: 'docs/orders.md', plus: 64, minus: 0 },
        { kind: 'tool', name: 'Edit', detail: 'docs/products.md', plus: 71, minus: 2 },
        { kind: 'tool', name: 'Edit', detail: 'docs/webhooks.md', plus: 48, minus: 0 },
        { kind: 'text', text: 'All 18 endpoints are documented, each with a curl example that I ran against the local server.' },
      ],
      afterAnswer: [],
      diffs: [
        {
          path: 'docs/orders.md',
          lines: [
            add('## Create an order'),
            add(''),
            add('`POST /v1/orders`'),
            add(''),
            add('Returns the order with its total in cents.'),
          ],
        },
      ],
    },
    {
      id: 'deps',
      title: 'Update dependencies',
      agent: 'claude',
      workspace: 'api',
      branch: 'chore/deps',
      status: 'idle',
      time: '8h',
      items: [
        { kind: 'user', text: 'Update minor and patch versions, run the tests, and open a pull request.' },
        { kind: 'worked', label: 'Worked for 4m 3s' },
        { kind: 'text', text: 'Updated 14 packages. Tests pass, and the pull request is open with the changelog links.' },
      ],
      queue: [],
      afterAnswer: [],
      diffs: [
        {
          path: 'package.json',
          lines: [
            same('  "dependencies": {'),
            del('    "fastify": "^5.2.0",'),
            add('    "fastify": "^5.6.1",'),
            same('    "zod": "^3.24.4",'),
          ],
        },
      ],
    },
  ],
  tasks: [
    { id: 'SHOP-31', title: 'Send a receipt after checkout', status: 'todo', priority: 3, label: 'feature', sessionId: null },
    { id: 'SHOP-34', title: 'Rate-limit the public API', status: 'todo', priority: 4, label: 'security', sessionId: null },
    { id: 'SHOP-36', title: 'Remember the last filter used', status: 'todo', priority: 1, label: 'improvement', sessionId: null },
    { id: 'SHOP-28', title: 'Add passkey sign-in', status: 'in_progress', priority: 3, label: 'feature', sessionId: 'passkeys' },
    { id: 'SHOP-29', title: 'Fix cart total rounding', status: 'in_progress', priority: 4, label: 'bug', sessionId: 'cart' },
    { id: 'SHOP-25', title: 'Speed up product search', status: 'in_review', priority: 2, label: 'improvement', sessionId: 'search' },
    { id: 'SHOP-22', title: 'Show stock on the product page', status: 'done', priority: 2, label: 'feature', sessionId: null },
    { id: 'SHOP-19', title: 'Move images to WebP', status: 'done', priority: 1, label: 'improvement', sessionId: null },
  ],
  automationId: 'deps',
  automations: [
    {
      id: 'deps',
      title: 'Update dependencies',
      schedule: 'Daily at 2:00 AM',
      agent: 'claude',
      prompt: 'Update minor and patch versions, run the tests, and open a pull request.',
      enabled: true,
      runs: [
        { id: 'deps-1', when: 'Today, 2:00 AM', running: false },
        { id: 'deps-2', when: 'Yesterday, 2:00 AM', running: false },
        { id: 'deps-3', when: 'Thursday, 2:00 AM', running: false },
      ],
    },
    {
      id: 'triage',
      title: 'Sort new issues',
      schedule: 'Every hour',
      agent: 'codex',
      prompt: 'Read issues opened since the last run. Label each one, and answer the ones the docs already cover.',
      enabled: true,
      runs: [
        { id: 'triage-1', when: 'Today, 9:00 AM', running: false },
        { id: 'triage-2', when: 'Today, 8:00 AM', running: false },
      ],
    },
    {
      id: 'flaky',
      title: 'Look for flaky tests',
      schedule: 'Weekly on Mon at 6:00 AM',
      agent: 'opencode',
      prompt: 'Run the full suite ten times. For every test that fails at least once, find the cause and open a task.',
      enabled: false,
      runs: [{ id: 'flaky-1', when: 'Monday, 6:00 AM', running: false }],
    },
  ],
};

export type DemoFile = { path: string; code: string };

export const DEMO_FILES: DemoFile[] = [
  {
    path: 'src/auth/passkey.ts',
    code: `import { startRegistration } from '@simplewebauthn/browser';

export async function addPasskey(user: User) {
  const options = await api.passkeyOptions(user.id);
  const credential = await startRegistration(options);
  return api.savePasskey(user.id, credential);
}`,
  },
  {
    path: 'src/auth/session.ts',
    code: `const THIRTY_DAYS = 60 * 60 * 24 * 30;

export async function createSession(user: User) {
  const token = crypto.randomUUID();
  await store.set(token, user.id, { ttl: THIRTY_DAYS });
  return token;
}`,
  },
  {
    path: 'src/cart/total.ts',
    code: `export function cartTotal(items: Item[], discount: number) {
  const cents = items.reduce(
    (sum, i) => sum + toCents(i.price) * i.qty, 0,
  );
  return fromCents(Math.round(cents * (1 - discount)));
}`,
  },
  {
    path: 'src/search/query.ts',
    code: `export function searchProducts(term: string) {
  return db
    .select()
    .from(products)
    .where(sql\`name % \${term}\`)
    .orderBy(sql\`similarity(name, \${term}) desc\`)
    .limit(20);
}`,
  },
  {
    path: 'package.json',
    code: `{
  "name": "storefront",
  "scripts": {
    "dev": "vite",
    "test": "vitest run"
  }
}`,
  },
];
