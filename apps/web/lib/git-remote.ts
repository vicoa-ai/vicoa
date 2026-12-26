/**
 * Canonical identity of a git remote URL, `host/owner/repo`: the web twin of
 * the backend's `protocol/git_remotes.py`, which matches sessions to projects by
 * it (`projects.git_remote_key`). The two must agree; their tests share one
 * table of cases.
 *
 * One repo has many spellings: `git@github.com:org/repo.git` on one machine,
 * `https://github.com/org/repo` on another. The host is lowercased (the path
 * too on github.com, gitlab.com and bitbucket.org, where it is
 * case-insensitive); credentials, port, a trailing `.git` and surrounding
 * slashes are dropped. A local path or `file://` URL has no canonical form
 * (null): the same path on two machines is not the same repository. An SSH
 * host alias (`github-work:org/repo`) can't be expanded here and stays its own
 * host.
 */

const CASE_INSENSITIVE_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org']);
const NETWORK_SCHEMES = new Set(['ssh', 'git+ssh', 'ssh+git', 'git', 'http', 'https']);

// scheme://[user[:password]@]host[:port][/path]
const URL_FORM = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^:/]+)(?::\d*)?(\/.*)?$/;
// [user@]host:path, git's scp-like syntax: no slash before the colon (that is
// a local path), and the path may not start with "//".
const SCP_FORM = /^(?:[^@/:]+@)?([^@/:]+):(?!\/\/)(.*)$/;

export function canonicalGitRemote(url: string | null | undefined): string | null {
  const raw = url?.trim();
  if (!raw) return null;
  let host: string;
  let path: string;
  const asUrl = URL_FORM.exec(raw);
  if (asUrl) {
    if (!NETWORK_SCHEMES.has(asUrl[1].toLowerCase())) return null;
    host = asUrl[2];
    path = asUrl[3] ?? '';
  } else {
    const asScp = SCP_FORM.exec(raw);
    if (!asScp) return null;
    host = asScp[1];
    path = asScp[2];
    // `C:\repo` / `C:/repo`: a Windows drive, not a one-letter host.
    if (host.length === 1) return null;
  }
  host = host.toLowerCase();
  path = path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (path.toLowerCase().endsWith('.git')) path = path.slice(0, -'.git'.length).replace(/\/+$/, '');
  if (!host || !path) return null;
  if (CASE_INSENSITIVE_HOSTS.has(host)) path = path.toLowerCase();
  return `${host}/${path}`;
}

/**
 * Whether two remotes name the same repository: by canonical form, or, for
 * remotes that have none (local paths), by exact text, the way the backend's
 * matcher compares them. `aKey` is a precomputed canonical form of `a` (a
 * project's `git_remote_key`), when the caller has one.
 */
export function sameGitRemote(
  a: string | null | undefined,
  b: string | null | undefined,
  aKey?: string | null,
): boolean {
  if (!a || !b) return false;
  const keyA = aKey ?? canonicalGitRemote(a);
  const keyB = canonicalGitRemote(b);
  if (keyA !== null || keyB !== null) return keyA === keyB;
  return a.trim() === b.trim();
}

/** A remote as people say it: `org/repo` (the canonical path, without the
 *  host), or the URL itself when it has no canonical form. */
export function gitRemoteLabel(url: string, key?: string | null): string {
  const canonical = key ?? canonicalGitRemote(url);
  if (!canonical) return url.trim();
  const slash = canonical.indexOf('/');
  return slash === -1 ? canonical : canonical.slice(slash + 1);
}

/** One shell word, single-quoted unless it only holds characters no shell
 *  treats specially. */
function shellWord(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/** `git clone <url> <path>` for a shell, with a leading `~/` left unquoted so
 *  the shell still expands it. */
export function gitCloneCommand(url: string, path: string): string {
  const target =
    path === '~' ? '~' : path.startsWith('~/') ? `~/${shellWord(path.slice(2))}` : shellWord(path);
  return `git clone ${shellWord(url.trim())} ${target}`;
}
