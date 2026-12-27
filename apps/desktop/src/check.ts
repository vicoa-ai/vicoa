/**
 * Smoke checks for the daemon-manager pure helpers (`pnpm run check`).
 * No test framework — plain assertions; exits non-zero on failure.
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { PageErrors } from './browser-errors';
import { cropTo, parseOrigin, parseSpot } from './browser-inspect';
import { browserUserAgent, isPageUrl, loopbackEndpoint, parseChords } from './browser-address';
import { isOlderVersion, launcherTargetIsStale, parseCliVersionOutput } from './cli-link';
import { getWriteKey, normalizeBaseUrl, withoutWriteKey, withWriteKey } from './credentials';
import {
  DaemonManager,
  backoffDelayMs,
  buildDaemonArgs,
  buildSpawnEnv,
  parseCloudDetail,
  parseCloudStatus,
  resolveDaemonCommand,
  spawnFailure,
} from './daemon-manager';
import { blockedByWindowsSettings, notificationSettingsUrl } from './notification-settings';
import {
  mergeDaemonPath,
  mergePathEntries,
  parseEnvBlock,
  readLoginShellEnv,
  readLoginShellPath,
  readSavedShellPath,
  resolveDaemonEnv,
  shellVarsForDaemon,
} from './resolve-path';

// --- notification settings --------------------------------------------------
assert.ok(blockedByWindowsSettings('Settings prevent the notification from being delivered.'));
assert.ok(
  blockedByWindowsSettings(
    'WinAPI: Show failed, ERROR Settings prevent the notification type from being delivered.',
  ),
);
assert.equal(blockedByWindowsSettings('The notification platform is unavailable.'), false);
assert.equal(notificationSettingsUrl('win32', '10.0.26100', 'app.id'), 'ms-settings:notifications');
assert.equal(
  notificationSettingsUrl('darwin', '22.0.0', 'app.id'),
  'x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=app.id',
);
assert.equal(
  notificationSettingsUrl('darwin', '21.6.0', 'app.id'),
  'x-apple.systempreferences:com.apple.preference.notifications',
);
assert.equal(notificationSettingsUrl('linux', '6.8.0', 'app.id'), null);

// --- browser tabs -----------------------------------------------------------
assert.ok(isPageUrl('http://localhost:3000') && isPageUrl('https://a.dev') && isPageUrl('about:blank'));
for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'chrome://version', 'about:config', '', 'localhost:3000']) {
  assert.equal(isPageUrl(url), false, `${url} is not a page`);
}
assert.deepEqual(loopbackEndpoint('http://localhost:3000/a'), { host: 'localhost', port: 3000 });
assert.deepEqual(loopbackEndpoint('https://app.localhost'), { host: 'localhost', port: 443 });
assert.deepEqual(loopbackEndpoint('http://[::1]:5173'), { host: '::1', port: 5173 });
for (const url of ['http://example.com', 'http://192.168.1.1:80', 'http://localhost.example.com', 'ftp://localhost']) {
  assert.equal(loopbackEndpoint(url), null, `${url} is not on this computer`);
}
assert.equal(
  browserUserAgent(
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Vicoa/0.2.16 Chrome/150.0.0.0 Electron/43.1.0 Safari/537.36',
  ),
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
);
assert.deepEqual(parseChords([{ code: 'KeyL', meta: true }, { code: 1 }, null, 'x']), [
  { code: 'KeyL', meta: true, ctrl: false, alt: false, shift: false },
]);
assert.deepEqual(parseChords('nonsense'), []);
assert.deepEqual(parseSpot({ x: 0.5, y: 0.25, up: 1, more: true }), { x: 0.5, y: 0.25, up: 1 });
for (const spot of [null, 'x', { x: 1, y: 1 }, { x: '1', y: 1, up: 0 }, { x: NaN, y: 1, up: 0 }]) {
  assert.equal(parseSpot(spot), null);
}
assert.deepEqual(parseOrigin({ components: ['Save', 'Save', 3, '', 'Form', 'Page', 'App', 'Root'], source: 'src/a.tsx' }), {
  components: ['Save', 'Form', 'Page', 'App'],
  source: 'src/a.tsx',
});
assert.deepEqual(parseOrigin({ components: 'x', source: {} }), { components: [], source: null });
assert.deepEqual(parseOrigin(undefined), { components: [], source: null });
const picture = { width: 400, height: 200 };
assert.deepEqual(cropTo({ left: 0.25, top: 0.5, width: 0.5, height: 0.25 }, picture), { x: 100, y: 100, width: 200, height: 50 });
assert.deepEqual(cropTo({ left: -0.1, top: 0.9, width: 2, height: 1 }, picture), { x: 0, y: 180, width: 400, height: 20 });
for (const area of [null, {}, { left: 1.5, top: 0, width: 1, height: 1 }]) assert.equal(cropTo(area, picture), null);

const pageErrors = new PageErrors();
pageErrors.add('Uncaught Error: a', 'http://localhost:3000/a.js', 3);
pageErrors.add('Uncaught Error: a', 'http://localhost:3000/a.js', 3);
pageErrors.add('%o\n\n%s\n Error: b', '', 0);
assert.equal(pageErrors.waiting, 2, 'the same error counts once');
assert.deepEqual(pageErrors.take(), [
  { text: 'Uncaught Error: a', at: 'http://localhost:3000/a.js:3', count: 2 },
  { text: 'Error: b', at: '', count: 1 },
]);
pageErrors.add('Uncaught Error: a', 'http://localhost:3000/a.js', 3);
assert.equal(pageErrors.waiting, 0, 'one that was taken stays taken');
pageErrors.clear();
pageErrors.add('Uncaught Error: a', 'http://localhost:3000/a.js', 3);
assert.equal(pageErrors.waiting, 1, 'until the page loads again');
for (let i = 0; i < 80; i += 1) pageErrors.add(`Error: ${i}`, '', 0);
assert.equal(pageErrors.waiting, 50);

// --- resolveDaemonCommand ---------------------------------------------------
assert.deepEqual(resolveDaemonCommand({}), ['vicoa'], 'default command is vicoa on PATH');
assert.deepEqual(
  resolveDaemonCommand({ VICOA_DAEMON_CMD: '  ' }),
  ['vicoa'],
  'blank override falls back to vicoa',
);
assert.deepEqual(
  resolveDaemonCommand({}, '/Applications/Vicoa.app/Contents/Resources/daemon/vicoa'),
  ['/Applications/Vicoa.app/Contents/Resources/daemon/vicoa'],
  'bundled daemon preferred over PATH',
);
assert.deepEqual(
  resolveDaemonCommand(
    { VICOA_DAEMON_CMD: 'python -m vicoa.cli' },
    '/Applications/Vicoa.app/Contents/Resources/daemon/vicoa',
  ),
  ['python', '-m', 'vicoa.cli'],
  'VICOA_DAEMON_CMD overrides even the bundled daemon',
);
assert.deepEqual(
  resolveDaemonCommand({}, null),
  ['vicoa'],
  'null bundled path falls back to PATH',
);
assert.deepEqual(
  resolveDaemonCommand({
    VICOA_DAEMON_CMD:
      'conda run --no-capture-output -n dev312 --cwd /w/vicoa-backend/src python -m vicoa.cli',
  }),
  [
    'conda',
    'run',
    '--no-capture-output',
    '-n',
    'dev312',
    '--cwd',
    '/w/vicoa-backend/src',
    'python',
    '-m',
    'vicoa.cli',
  ],
  'VICOA_DAEMON_CMD splits on whitespace',
);

// --- buildDaemonArgs ----------------------------------------------------------
assert.deepEqual(
  buildDaemonArgs({ port: 4123, localOnly: true }),
  ['daemon', '--local-listener', '--local-port', '4123', '--local-only'],
  'local-only spawn args',
);
assert.deepEqual(
  buildDaemonArgs({ port: 4123, localOnly: false }),
  ['daemon', '--local-listener', '--local-port', '4123'],
  'authenticated spawn args omit --local-only',
);
assert.deepEqual(
  buildDaemonArgs({ port: 4123, localOnly: false, takeover: true }),
  ['daemon', '--local-listener', '--local-port', '4123', '--takeover'],
  'cloud mode adds --takeover when requested',
);
assert.deepEqual(
  buildDaemonArgs({ port: 4123, localOnly: true, takeover: false }),
  ['daemon', '--local-listener', '--local-port', '4123', '--local-only'],
  'local-only never gets --takeover',
);
assert.deepEqual(
  buildDaemonArgs({
    port: 4123,
    localOnly: false,
    takeover: true,
    baseUrl: 'https://alpha.example',
  }),
  [
    'daemon',
    '--local-listener',
    '--local-port',
    '4123',
    '--base-url',
    'https://alpha.example',
    '--takeover',
  ],
  'cloud mode names its server with --base-url',
);
assert.deepEqual(
  buildDaemonArgs({ port: 4123, localOnly: true, baseUrl: 'https://alpha.example' }),
  ['daemon', '--local-listener', '--local-port', '4123', '--local-only'],
  'local-only never gets --base-url',
);
assert.deepEqual(
  buildDaemonArgs({ port: 4123, localOnly: false, baseUrl: '' }),
  ['daemon', '--local-listener', '--local-port', '4123'],
  'an empty base URL adds no flag',
);

// --- parseCloudStatus ---------------------------------------------------------
assert.equal(
  parseCloudStatus('{"status":"ok","mode":"local-only","machine_id":"local","cloud":null}'),
  null,
  'local-only daemon reports cloud=null',
);
assert.equal(
  parseCloudStatus('{"status":"ok","mode":"cloud","cloud":"connected"}'),
  'connected',
  'connected cloud status',
);
assert.equal(parseCloudStatus('{"cloud":"connecting"}'), 'connecting');
assert.equal(parseCloudStatus('{"cloud":"auth_failed"}'), 'auth_failed');
assert.equal(
  parseCloudStatus('{"cloud":"machine_limit"}'),
  'machine_limit',
  'plan-capacity give-up is its own status, not an unknown value — parsing it as '
    + 'undefined would make the tray report the daemon as connected',
);
assert.equal(
  parseCloudStatus('{"status":"ok","mode":"cloud","machine_id":"m1"}'),
  undefined,
  'older daemon without the field -> undefined (fallback behavior)',
);
assert.equal(parseCloudStatus('{"cloud":"bogus-value"}'), undefined, 'unknown value -> undefined');

// --- parseCloudDetail ---------------------------------------------------------
assert.equal(
  parseCloudDetail('{"cloud":"machine_limit","cloud_detail":"Your plan includes 1 machine."}'),
  'Your plan includes 1 machine.',
  "the server's sentence is what the dialog quotes",
);
assert.equal(parseCloudDetail('{"cloud":"connected","cloud_detail":""}'), '');
assert.equal(
  parseCloudDetail('{"cloud":"connected"}'),
  '',
  'older daemon without the field -> empty, never undefined',
);
assert.equal(parseCloudDetail('not json'), '', 'malformed body -> empty');
assert.equal(parseCloudStatus('not json'), undefined, 'malformed body -> undefined');

// --- full command assembly (what DaemonManager actually spawns) -------------
{
  const [cmd, ...leading] = resolveDaemonCommand({
    VICOA_DAEMON_CMD: 'conda run -n dev312 python -m vicoa.cli',
  });
  const argv = [cmd, ...leading, ...buildDaemonArgs({ port: 9100, localOnly: true })];
  assert.deepEqual(argv, [
    'conda',
    'run',
    '-n',
    'dev312',
    'python',
    '-m',
    'vicoa.cli',
    'daemon',
    '--local-listener',
    '--local-port',
    '9100',
    '--local-only',
  ]);
}

// --- buildSpawnEnv ------------------------------------------------------------
{
  const env = buildSpawnEnv(
    { PATH: '/usr/bin', HOME: '/home/u' },
    { nonce: 'abc123', origin: 'http://localhost:3000' },
  );
  assert.equal(env.VICOA_LOCAL_NONCE, 'abc123');
  assert.equal(env.VICOA_LOCAL_ORIGIN, 'http://localhost:3000');
  assert.equal(env.PATH, '/usr/bin', 'inherits base env');
  assert.equal(env.HOME, '/home/u', 'inherits base env');
}
{
  // pathOverride replaces PATH for the daemon child only.
  const env = buildSpawnEnv(
    { PATH: '/usr/bin', HOME: '/home/u' },
    { nonce: 'n', origin: 'o', pathOverride: '/opt/homebrew/bin:/usr/bin' },
  );
  assert.equal(env.PATH, '/opt/homebrew/bin:/usr/bin', 'pathOverride replaces PATH');
  assert.equal(env.HOME, '/home/u', 'other env untouched');
}
{
  // Empty pathOverride is a no-op (never blank PATH out).
  const env = buildSpawnEnv(
    { PATH: '/usr/bin' },
    { nonce: 'n', origin: 'o', pathOverride: '' },
  );
  assert.equal(env.PATH, '/usr/bin', 'empty pathOverride leaves PATH intact');
}
{
  // Login-shell vars layer over the inherited env; the contract vars still win.
  const env = buildSpawnEnv(
    { PATH: '/usr/bin', HOME: '/home/u', LANG: 'C' },
    {
      nonce: 'n',
      origin: 'o',
      pathOverride: '/shell/bin:/usr/bin',
      shellVars: { JAVA_HOME: '/jdk', LANG: 'en_US.UTF-8', VICOA_LOCAL_NONCE: 'shell' },
    },
  );
  assert.equal(env.JAVA_HOME, '/jdk', 'shell-only var reaches the daemon');
  assert.equal(env.LANG, 'en_US.UTF-8', 'shell value wins over launchd');
  assert.equal(env.VICOA_LOCAL_NONCE, 'n', 'contract var is not overridable');
  assert.equal(env.PATH, '/shell/bin:/usr/bin', 'PATH still comes from pathOverride');
}

// --- mergePathEntries (PATH merge/de-dup pure fn) -----------------------------
assert.equal(
  mergePathEntries(['/opt/homebrew/bin:/usr/bin', '/usr/bin:/bin', null, '/opt/homebrew/bin']),
  '/opt/homebrew/bin:/usr/bin:/bin',
  'de-dups across fragments, preserves first-seen order',
);
assert.equal(mergePathEntries([]), '', 'no fragments -> empty');
assert.equal(mergePathEntries([undefined, null, '']), '', 'nullish/empty fragments -> empty');
assert.equal(
  mergePathEntries(['/a::/b:', '', '/a:/c']),
  '/a:/b:/c',
  'drops empty segments and later duplicates',
);

// --- backoffDelayMs -----------------------------------------------------------
{
  // Deterministic mid-point jitter (random=0.5 => factor 1.0).
  const mid = (): number => 0.5;
  assert.equal(backoffDelayMs(0, mid), 1_000, 'first retry ~1s');
  assert.equal(backoffDelayMs(1, mid), 2_000);
  assert.equal(backoffDelayMs(4, mid), 16_000);
  assert.equal(backoffDelayMs(10, mid), 30_000, 'capped at 30s');
  for (let attempt = 0; attempt < 12; attempt += 1) {
    for (const r of [0, 0.25, 0.75, 0.999]) {
      const d = backoffDelayMs(attempt, () => r);
      assert.ok(d >= 800 && d <= 36_000, `jittered delay in bounds (attempt=${attempt}, r=${r}, d=${d})`);
    }
  }
}

// --- spawnFailure -------------------------------------------------------------
assert.equal(spawnFailure(Object.assign(new Error('spawn'), { code: 'ENOENT' })), 'missing');
assert.equal(
  spawnFailure(Object.assign(new Error('spawn'), { code: 'EACCES' })),
  undefined,
  'a refused spawn is not a missing file',
);

// --- mergeDaemonPath ----------------------------------------------------------
{
  const env = { PATH: '/usr/bin:/bin', HOME: '/nonexistent-home' };
  const merged = mergeDaemonPath('/opt/tools/bin:/usr/bin', env);
  assert.ok(merged.path !== null, 'a shell dir the inherited PATH lacks -> override');
  assert.ok(
    merged.path?.startsWith('/opt/tools/bin:/usr/bin:/bin'),
    'shell PATH first, then inherited, then fallbacks',
  );
  const noShell = mergeDaemonPath(null, {
    PATH: '/opt/homebrew/bin:/usr/local/bin:/nonexistent-home/.local/bin:/nonexistent-home/.npm-global/bin:/usr/bin:/bin',
    HOME: '/nonexistent-home',
  });
  assert.equal(noShell.path, null, 'nothing new over the inherited PATH -> leave PATH alone');
}

// --- parseEnvBlock / shellVarsForDaemon -----------------------------------------
{
  const mark = '__M__';
  const block = `Welcome!\n${mark}PATH=/a:/b\0NOTE=x=y\0MULTI=one\ntwo\0${mark}bye\n`;
  assert.deepEqual(
    parseEnvBlock(block, mark),
    { PATH: '/a:/b', NOTE: 'x=y', MULTI: 'one\ntwo' },
    'only the fenced block; values keep "=" and newlines',
  );
  assert.equal(parseEnvBlock(`${mark}PATH=/a\0`, mark), null, 'unterminated fence -> null');
  assert.equal(parseEnvBlock('PATH=/a\0', mark), null, 'no fence -> null');
  assert.equal(parseEnvBlock(`${mark}HOME=/h\0${mark}`, mark), null, 'no PATH -> null');

  assert.deepEqual(
    shellVarsForDaemon({
      PATH: '/a',
      JAVA_HOME: '/jdk',
      SHLVL: '2',
      PWD: '/x',
      _: '/usr/bin/env',
      VICOA_API_URL: 'http://pinned',
      ELECTRON_RUN_AS_NODE: '1',
    }),
    { JAVA_HOME: '/jdk' },
    'PATH, shell bookkeeping, VICOA_* and ELECTRON_* never reach the daemon',
  );
}

// --- credentials.json (mirror of backend/src/vicoa/credentials_state.py) ------
{
  const hosted = 'https://agents.vicoa.ai';
  const selfHost = 'http://vicoa.example.com:8080';
  const perDeployment = { keys: { [hosted]: { write_key: 'cli' } } };
  const mixed = { ...perDeployment, write_key: 'desktop' };

  assert.equal(normalizeBaseUrl(' https://Agents.Vicoa.AI// '), hosted, 'normalize: trim, trailing /, lowercase');

  assert.equal(getWriteKey({}, hosted), null, 'no file -> no key');
  assert.equal(getWriteKey({ write_key: '' }, hosted), null, 'empty key -> no key');
  assert.equal(getWriteKey({ write_key: 'flat' }, hosted), 'flat', 'legacy flat key belongs to the reader');
  assert.equal(getWriteKey(perDeployment, `${hosted}/`), 'cli', 'per-deployment lookup is normalized');
  assert.equal(getWriteKey(perDeployment, selfHost), null, 'another deployment has no key');
  assert.equal(getWriteKey(mixed, hosted), 'cli', 'keys map wins over a stray flat key');
  assert.equal(getWriteKey(mixed, selfHost), null, 'stray flat key is ignored once keys exist');

  assert.deepEqual(
    withWriteKey({ write_key: 'old', other: 1 }, hosted, 'new'),
    { other: 1, keys: { [hosted]: { write_key: 'new' } } },
    'save migrates a legacy file, keeps unknown fields, strips the flat key',
  );
  assert.deepEqual(
    withWriteKey({ keys: { [selfHost]: { write_key: 's' } } }, `${hosted}/`, 'h'),
    { keys: { [selfHost]: { write_key: 's' }, [hosted]: { write_key: 'h' } } },
    'save keeps other deployments and files under the normalized URL',
  );
  assert.deepEqual(
    withWriteKey(mixed, hosted, 'new'),
    { keys: { [hosted]: { write_key: 'new' } } },
    'save over a mixed file replaces the entry and strips the flat key',
  );
  assert.deepEqual(mixed, { keys: { [hosted]: { write_key: 'cli' } }, write_key: 'desktop' }, 'input not mutated');

  assert.deepEqual(
    withoutWriteKey({ keys: { [selfHost]: { write_key: 's' }, [hosted]: { write_key: 'h' } } }, hosted),
    { keys: { [selfHost]: { write_key: 's' } } },
    'remove drops only this deployment',
  );
  assert.deepEqual(withoutWriteKey({ write_key: 'flat' }, hosted), { keys: {} }, 'remove clears a legacy file');
  assert.deepEqual(withoutWriteKey(mixed, hosted), { keys: {} }, 'remove clears the entry and the flat key');
  assert.equal(withoutWriteKey(perDeployment, selfHost), null, 'nothing to remove -> null (no write)');
}

// --- isOlderVersion / launcherTargetIsStale (cli-link launch-time self-heal) ----
assert.equal(isOlderVersion('1.7.9', '1.9.13'), true, 'older minor');
assert.equal(isOlderVersion('1.9.9', '1.9.13'), true, 'numeric, not lexical');
assert.equal(isOlderVersion('v1.9.12', '1.9.13'), true, 'leading v ignored');
assert.equal(isOlderVersion('1.9.13', '1.9.13'), false, 'same version is not older');
assert.equal(isOlderVersion('2.0.0', '1.9.13'), false, 'newer is not older');
assert.equal(isOlderVersion('daemon', '1.9.13'), false, 'non-version label is never older');
assert.equal(isOlderVersion('1.9.0-rc.1', '1.9.13'), false, 'pre-release label is left alone');
assert.equal(parseCliVersionOutput('vicoa version 1.9.13\n'), '1.9.13', 'reads `vicoa --version`');
assert.equal(parseCliVersionOutput('vicoa version 2.0.0rc1'), '2.0.0rc1', 'keeps a pre-release suffix');
assert.equal(parseCliVersionOutput('usage: vicoa [-h]'), null, 'no version in the output -> null');
{
  // Mirrors the Unix runtime: <root>/<version> is a real dir (curl install) or a
  // link to the app's daemon dir; the launcher runs <root>/current/vicoa.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vicoa-check-runtime-'));
  try {
    const appDaemon = path.join(root, 'App.app', 'daemon');
    fs.mkdirSync(appDaemon, { recursive: true });
    const appBinary = path.join(appDaemon, 'vicoa');
    fs.writeFileSync(appBinary, '');
    const curlInstall = (version: string): string => {
      fs.mkdirSync(path.join(root, version));
      fs.writeFileSync(path.join(root, version, 'vicoa'), '');
      return path.join(root, version, 'vicoa');
    };
    const old = curlInstall('1.7.9');
    const same = curlInstall('1.9.13');
    const newer = curlInstall('2.0.0');
    fs.symlinkSync(appDaemon, path.join(root, '1.9.12'));
    fs.symlinkSync(path.join(root, 'gone'), path.join(root, '1.7.8'));

    const stale = (exe: string, label: string | null): boolean =>
      launcherTargetIsStale(exe, label, appBinary, '1.9.13');
    assert.equal(stale(old, '1.7.9'), true, 'older curl install is re-pointed');
    assert.equal(stale(same, '1.9.13'), false, 'same-version curl install is left alone');
    assert.equal(stale(newer, '2.0.0'), false, 'newer standalone install is left alone');
    assert.equal(stale(old, null), false, 'no version label -> left alone');
    assert.equal(
      stale(path.join(root, '1.9.12', 'vicoa'), '1.9.12'),
      false,
      'an older label that already runs this app (bundled update) is a no-op',
    );
    assert.equal(stale(path.join(root, '1.7.8', 'vicoa'), '1.7.8'), true, 'dangling link is healed');
    assert.equal(stale(path.join(root, 'missing', 'vicoa.exe'), 'missing'), true, 'missing exe is healed');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// --- readLoginShellEnv / resolveDaemonEnv (async; never block or reject) --------
/** A stand-in "shell": ignores its flags, runs the probe command (its last arg) with `body` around it. */
function writeFakeShell(dir: string, name: string, body: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/bin/sh\nfor a; do last="$a"; done\n${body}\n`, { mode: 0o755 });
  return file;
}

async function checkLoginShellProbe(): Promise<void> {
  if (process.platform === 'win32') {
    return; // POSIX shells only
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vicoa-check-'));
  const base = { PATH: '/usr/bin:/bin', HOME: '/nonexistent-home' };
  try {
    // Output around the fenced block (a banner, a goodbye) is ignored, and the
    // probe flag is visible to the profile.
    const goodShell = writeFakeShell(
      tmp,
      'good-shell',
      'echo "Welcome!"\nPATH=/fake/one:/fake/two MULTI="one\ntwo" VICOA_API_URL=http://pinned /bin/sh -c "$last"\necho bye',
    );
    const good = await readLoginShellEnv({ ...base, SHELL: goodShell });
    assert.ok(good.ok, 'probe answers');
    if (good.ok) {
      assert.equal(good.mode, 'interactive', 'first attempt is the interactive login shell');
      assert.equal(good.env.PATH, '/fake/one:/fake/two', 'PATH from the fenced env block');
      assert.equal(good.env.MULTI, 'one\ntwo', 'multi-line values survive');
      assert.equal(good.env.VICOA_RESOLVING_ENVIRONMENT, '1', 'profile can tell it is being probed');
    }
    assert.equal(await readLoginShellPath({ ...base, SHELL: goodShell }), '/fake/one:/fake/two');

    // An interactive shell that prints nothing (an rc that execs tmux) -> the
    // non-interactive login shell answers instead.
    const noInteractive = writeFakeShell(
      tmp,
      'no-interactive-shell',
      '[ "$2" = "-i" ] && exit 0\nPATH=/fake/login /bin/sh -c "$last"',
    );
    const login = await readLoginShellEnv({ ...base, SHELL: noInteractive });
    assert.ok(login.ok && login.mode === 'login' && login.env.PATH === '/fake/login', 'falls back to -l -c');

    // A shell that answers but keeps stdout open (a background job the profile
    // started) is done at the closing marker, not when the pipe closes.
    const lingering = writeFakeShell(tmp, 'lingering-shell', 'PATH=/fake/one /bin/sh -c "$last"\nexec sleep 3');
    let started = Date.now();
    const lingered = await readLoginShellEnv({ ...base, SHELL: lingering });
    assert.ok(lingered.ok, 'lingering shell still answers');
    assert.ok(Date.now() - started < 2_000, `done at the marker (${Date.now() - started}ms)`);

    // A shell that never answers resolves a timeout at the budget, not a hang.
    const hungShell = writeFakeShell(tmp, 'hung-shell', 'exec sleep 10');
    started = Date.now();
    const hung = await readLoginShellEnv({ ...base, SHELL: hungShell }, 1_500);
    const elapsed = Date.now() - started;
    assert.ok(!hung.ok && hung.reason === 'timeout', 'hung shell -> timeout');
    assert.ok(elapsed >= 1_200 && elapsed < 4_000, `hung shell cut off at the budget (${elapsed}ms)`);

    // A missing shell binary fails fast, never throws.
    const missing = path.join(tmp, 'nonexistent');
    const gone = await readLoginShellEnv({ ...base, SHELL: missing });
    assert.ok(!gone.ok && gone.reason === 'spawn-error', 'missing shell -> spawn-error');

    // A good probe saves its PATH; a later failed one stands on it.
    const savedPathFile = path.join(tmp, 'state', 'login-shell-path.json');
    const fromShell = await resolveDaemonEnv({ ...base, SHELL: goodShell }, { savedPathFile });
    assert.equal(fromShell.source, 'shell');
    assert.ok(fromShell.path?.startsWith('/fake/one:/fake/two:/usr/bin:/bin'), 'shell PATH first');
    assert.equal(fromShell.shellVars.MULTI, 'one\ntwo', 'shell vars carried');
    assert.equal(fromShell.shellVars.VICOA_API_URL, undefined, 'VICOA_* dropped');
    assert.equal(readSavedShellPath(savedPathFile), '/fake/one:/fake/two', 'good PATH saved');

    const fromSaved = await resolveDaemonEnv({ ...base, SHELL: missing }, { savedPathFile });
    assert.equal(fromSaved.source, 'saved', 'failed probe -> saved PATH');
    assert.equal(fromSaved.detail, 'spawn-error');
    assert.ok(fromSaved.path?.startsWith('/fake/one:/fake/two:'), 'saved PATH first');
    assert.deepEqual(fromSaved.shellVars, {}, 'no shell vars without a probe');
    assert.equal(fromSaved.complete, false, 'a saved PATH is a stand-in, not a complete answer');
    assert.equal(fromShell.complete, true, 'the interactive login shell is a complete answer');

    // The non-interactive fallback never read the rc files, so it must neither
    // overwrite the saved PATH nor hide it: the saved (complete) PATH goes in
    // front of what the fallback printed. This is the shape of the Xcode-update
    // incident: the interactive attempt timed out, `-l -c` answered without
    // nvm/pnpm, and that degraded PATH used to replace the saved one.
    const hangsInteractive = writeFakeShell(
      tmp,
      'hangs-interactive-shell',
      '[ "$2" = "-i" ] && exec sleep 10\nPATH=/fake/login /bin/sh -c "$last"',
    );
    const degraded = await resolveDaemonEnv({ ...base, SHELL: hangsInteractive }, { savedPathFile, timeoutMs: 3_000 });
    assert.equal(degraded.source, 'shell', 'the fallback shell did answer');
    assert.equal(degraded.complete, false, 'but it is not a complete answer');
    assert.ok(degraded.detail.includes('interactive timeout'), `says why it fell back (${degraded.detail})`);
    assert.ok(degraded.path?.startsWith('/fake/one:/fake/two:/fake/login:'), `saved PATH merged in front (${degraded.path})`);
    assert.equal(readSavedShellPath(savedPathFile), '/fake/one:/fake/two', 'fallback PATH does not overwrite the saved one');

    const noSaved = await resolveDaemonEnv(
      { ...base, SHELL: noInteractive },
      { savedPathFile: path.join(tmp, 'never-saved.json') },
    );
    assert.equal(noSaved.complete, false, 'fallback with nothing saved is still incomplete');
    assert.ok(noSaved.path?.startsWith('/fake/login:'), 'fallback PATH used as is without a saved one');
    assert.equal(
      readSavedShellPath(path.join(tmp, 'never-saved.json')),
      null,
      'a fallback-only answer is never saved as the last good PATH',
    );

    const fromNothing = await resolveDaemonEnv(
      { ...base, SHELL: missing },
      { savedPathFile: path.join(tmp, 'absent.json') },
    );
    assert.equal(fromNothing.source, 'inherited', 'no probe, nothing saved -> inherited + fallbacks');

    fs.writeFileSync(path.join(tmp, 'garbage.json'), 'not json');
    assert.equal(readSavedShellPath(path.join(tmp, 'garbage.json')), null, 'unreadable saved file -> null');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// --- DaemonManager: a daemon that never answers ---------------------------------
async function checkUnresponsiveDaemon(): Promise<void> {
  if (process.platform === 'win32') {
    return; // the stand-in daemon is a shell script
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vicoa-check-'));
  let spawns = 0;
  const hang = (port: number): DaemonManager =>
    new DaemonManager({
      port,
      nonce: 'check',
      origin: 'http://localhost',
      env: { PATH: '/usr/bin:/bin', VICOA_DAEMON_CMD: writeFakeShell(tmp, 'hang', 'exec sleep 60') },
      envResolution: resolveDaemonEnv({ PATH: '/usr/bin:/bin', SHELL: '/nonexistent' }),
      log: (line) => {
        if (line.startsWith('spawning:')) spawns += 1;
      },
      healthzTimeoutMs: 300,
    });
  const healthz = http.createServer((_req, res) => res.end('{"cloud":"connecting"}'));
  try {
    const silent = hang(9); // discard: nothing answers /healthz here
    const seen: string[] = [];
    silent.onState((s) => seen.push(s.retryingAfterTimeout ? `${s.status}, retrying` : s.status));
    assert.equal(await silent.start(false), false);
    assert.equal(silent.state.status, 'failed', 'given up on, not left starting');
    assert.equal(silent.state.failure, 'timed_out');
    assert.equal(spawns, 2, 'replaced once before giving up');
    assert.deepEqual(seen, ['starting', 'starting, retrying', 'starting, retrying', 'failed']);

    await new Promise<void>((resolve) => healthz.listen(0, '127.0.0.1', resolve));
    const address = healthz.address();
    assert.ok(address !== null && typeof address === 'object');
    healthz.close();
    const slow = hang(address.port);
    slow.onState((s) => {
      if (s.retryingAfterTimeout && !healthz.listening) healthz.listen(address.port, '127.0.0.1');
    });
    assert.equal(await slow.start(false), true, 'the second attempt counts');
    assert.equal(slow.state.status, 'running');
    assert.equal(slow.state.retryingAfterTimeout, false);
    await slow.stop();
  } finally {
    healthz.close();
    healthz.closeAllConnections();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

void Promise.all([checkLoginShellProbe(), checkUnresponsiveDaemon()]).then(
  () => console.log('vicoa-desktop check: all assertions passed'),
  (err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  },
);
