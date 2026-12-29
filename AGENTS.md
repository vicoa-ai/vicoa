# AGENTS.md

Guidance for Claude Code, Codex, and other coding agents working in this
repository. Human contributors should start with `CONTRIBUTING.md`.

## Project overview

**Vicoa** (Vibe Code Anywhere) lets you run AI coding agents (Claude Code,
Codex, OpenCode) anywhere, on any device — start on your laptop, continue on
your phone, with real-time sync and notifications.

This repository is the complete, self-hostable stack: CLI, local daemon,
backend, web, desktop, and mobile app. It is
licensed **AGPLv3** (see `LICENSE`); contributions are accepted under the same
license (see `CONTRIBUTING.md`).

## Repository structure

```
vicoa/
├── backend/              # Python: FastAPI backend + MCP/REST servers + CLI/daemon
│   └── src/
│       ├── backend/      # user-facing REST API (web/mobile clients)
│       ├── servers/      # agent-facing REST + MCP + WebSocket
│       ├── shared/       # models, DB, config, auth, alembic migrations, hooks
│       ├── vicoa/        # the `vicoa` CLI and the local daemon
│       ├── protocol/     # wire contracts shared by daemon and servers
│       └── integrations/ # agent CLI wrappers (Claude Code, Codex, ACP, …)
├── apps/
│   ├── web/              # Next.js dashboard (also the desktop renderer) + docs
│   ├── desktop/          # Electron shell — bundles apps/web + the backend daemon
│   └── mobile/           # Flutter app (iOS/Android)
├── skills/               # agent skills that teach a coding agent to drive Vicoa
├── .agents/skills/       # skills for working on this repo (linked from .claude/skills)
└── .github/workflows/    # CI + release workflows, path-filtered per component
```

The OpenCode plugin lives in its own repo:
[`vicoa-ai/opencode-vicoa`](https://github.com/vicoa-ai/opencode-vicoa).

## Component commands

### backend (Python / FastAPI)

```bash
cd backend
make dev-install           # deps + dev tools
make pre-commit-install    # git hooks

make lint                  # linters + type checking
make format                # auto-format
make typecheck             # pyright only

make test                  # all tests
make test-unit             # unit only
make test-integration      # needs Docker

cd src/shared && alembic upgrade head
cd src/shared && alembic revision --autogenerate -m "Description"
```

**Architecture.** Two processes share one codebase: `backend.main` serves the
user-facing REST API, `servers.app` serves the agent-facing REST + MCP + the
WebSocket endpoint. PostgreSQL via SQLAlchemy. Dual authentication — human users
hold a token from the configured `AuthProvider` (Supabase, or the built-in
provider for self-hosting; `src/shared/auth/`), agents hold a Vicoa-signed RS256
API key of which only a SHA256 hash is stored. All messaging flows through the
`messages` table.

Run it locally with `./dev-start.sh` / `./dev-stop.sh`, or in Docker with
`docker compose up`. `scripts/dev-up.sh` (repo root) runs it together with the
web app and a daemon in one terminal, and Ctrl-C stops all of it.

### apps/web (Next.js)

```bash
cd apps/web
pnpm install
pnpm dev                   # dev server (turbopack); pnpm dev:no-turbo to disable
pnpm build && pnpm start   # production
```

Next.js 15 + React 19, shadcn/ui, provider-aware auth (`lib/auth/`: Supabase SSR,
or the built-in session cookie). Product documentation is a
Fumadocs collection under `content/docs/`.

### apps/desktop (Electron)

```bash
cd apps/desktop
pnpm install
pnpm dev                   # tsc && electron . (loads the apps/web dev server)
pnpm run package           # build renderer -> stage daemon -> package the app
```

An Electron shell that boots the `apps/web` renderer as a Next standalone
server and supervises a bundled backend daemon. See `apps/desktop/README.md`.

### apps/mobile (Flutter)

```bash
cd apps/mobile
flutter pub get
flutter run
flutter test && flutter analyze
```

FlutterFlow-generated base with heavy customization: Provider state
(`FFAppState`), Supabase auth with social login, custom actions in
`lib/custom_code/actions/`.

## Cross-component integration

**Auth.** Web dashboard and mobile authenticate with a token from the deployment's
identity provider — Supabase on the hosted service, the built-in email/password
provider when `AUTH_PROVIDER=builtin`. Agents (daemon, plugins) authenticate with
a Vicoa-signed RS256 API key, of which only a SHA256 hash is stored; it is checked
against `api_keys` on every request so a revoked key stops working immediately.

**Messages.** A client posts a message → the backend persists it in `messages`
→ the daemon/plugin picks it up → the agent's output is posted back → the
backend broadcasts to every connected client over WebSocket.

**Source of truth** is the backend's PostgreSQL. Web caches with SWR, and keeps
recently loaded sessions and lists in IndexedDB to paint a reload at once
(`apps/web/lib/client-cache.ts`); mobile is local-first with background sync.

## Working on a feature

1. Decide which components change.
2. Data-model changes go first: SQLAlchemy models in `src/shared/database/`,
   then an Alembic migration, then the API in `src/backend/api/` or
   `src/servers/api/`.
3. Update the API clients (web / mobile / daemon).
4. Then the UI, with its transitions: what appears, leaves, moves or changes in
   place is animated in the change that builds it, without being asked. Which
   piece to use, and what must stay still, is under **Motion** in
   `apps/web/AGENTS.md` (web and desktop) and `apps/mobile/AGENTS.md`.
5. Each component has its own test suite — run the relevant ones.

## Checks

CI runs these on every PR that touches the component (`.github/workflows/`,
path-filtered); run the same command before you push. A rule listed here is
enforced, so it is not repeated as prose elsewhere: to change it, change the
file named.

- **backend:** `make lint` (`backend-ci.yml`, job `lint`, runs
  `backend/scripts/lint.sh`):
  - `ruff check` with the default rules, plus a suppression must name its rule
    and silence something (`RUF100`, `PGH003`, `PGH004`;
    `backend/pyproject.toml`).
  - Import boundaries (`TID251`, a `ruff.toml` in each package): `vicoa`,
    `protocol` and `integrations` ship in the CLI wheel and may not import
    `backend`, `servers` or `shared`; `shared` may not import `backend` or
    `servers`. Tests are exempt.
  - `ruff format --check`.
  - `pyright` in basic mode (`backend/pyrightconfig.json`); an unneeded
    `# type: ignore` fails. It does not require annotations.
  - `scripts/check_websocket_freeze.py`: no new `.commit()` in an API module
    beyond `scripts/websocket_freeze_baseline.json` (write through `in_tx()`
    and `after_commit()`), and no `CREATE TRIGGER` or `pg_notify` in a new
    migration.
  - Job `test`: `alembic upgrade head` on an empty database, then `pytest`.
- **web:** `pnpm lint`, then `pnpm test` (`web-ci.yml`):
  - `tsc --noEmit`: `strict` plus `noUnusedLocals`, `noUnusedParameters`,
    `noImplicitReturns` and `noImplicitOverride` (`apps/web/tsconfig.json`).
  - `scripts/check-house-style.mjs`: no hardcoded hex colour in app chrome, no
    `alert()`/`confirm()`/`prompt()`, a scroll container styles its scrollbar,
    no literal ⌘ in UI text, no animation written outside `styles/motion.css`.
    Each failure names the fix.
  - `pnpm test`: Vitest.
- **desktop:** `pnpm lint` (`desktop-ci.yml`): `tsc --noEmit` with `strict`
  and `noUncheckedIndexedAccess` (`apps/desktop/tsconfig.json`).
- **mobile:** `flutter analyze` and `flutter test` (`mobile-ci.yml`). Only an
  analyzer error fails CI; infos and warnings don't.
- **CLI installers:** `sh apps/web/scripts/check-install.sh`, and
  `check-install.ps1` on a Windows runner (`cli-install-ci.yml`). They cover
  `apps/web/public/install.sh` and `install.ps1`, and the npm launcher on
  Node.js 12. `cli-upgrade-ci.yml` runs `backend/scripts/check_upgrade.py`:
  `vicoa upgrade` and the offer at start, on a packaged build of each platform.
- **Local only:** the repo-root `.pre-commit-config.yaml` (run
  `pre-commit install` from the repo root): gitleaks, `ruff --fix` and
  `ruff format`, and a schema change without an Alembic migration. CI runs
  none of these three.

## Previewing a branch

To let someone review a branch from another machine (or in the Vicoa app),
`.agents/skills/stack-preview/` runs the whole stack from the checkout behind
one public tunnel URL. Invoke it as `/stack-preview` in Claude Code or
`$stack-preview` in Codex; any other agent can follow its `SKILL.md`. It never
starts on its own.

To prove a change works before asking anyone to look, `.agents/skills/verify-vicoa/`
runs the stack from one exact commit on this machine only (`--provider local`)
and drives the surfaces the diff touches: the REST API, the CLI, the web
dashboard in a headless browser, and the mobile app on an iOS simulator or an
Android emulator. It reports a verdict with evidence, and works as well for an
independent verifier given someone else's commit.

Skills for working on this repo live in `.agents/skills/`, where Codex reads
them; each gets a relative symlink in `.claude/skills/` for Claude Code.
`skills/` is the separate catalog published for Vicoa users.

## House rules

- **Type safety** — annotate Python functions; in TypeScript, no explicit
  `any` and no `as` other than `as const`. No check catches these, nor a new
  `# type: ignore`, `# noqa` or `@ts-expect-error`, nor a catch-all that drops
  the error (`except Exception: pass`, an empty `catch`). When one can't be
  avoided, the line says why: a narrower type or exception would not do, or
  the value is checked first.
- **Comments** — write one only when the code can't say it. Keep: behaviour
  forced on us by a dependency, platform, vendor or protocol; a doc comment
  that defines a public API or a REST/CLI contract; a link to the issue or spec
  behind a constraint; a lint or formatter directive with its reason; a section
  header that is only a name. Also keep, in a line or two, what no code or test
  can carry: a visual choice, where a number comes from, why the obvious
  alternative was not taken. Don't narrate the next line, restate a name, or
  retell the change (that goes in the commit message). A comment explaining
  surprising behaviour in our own code means the code should change: rename,
  extract or test it in the same diff, then drop the comment. A comment stating
  a rule ("keep in sync with X") stays until a check enforces it.
- **User scoping is mandatory** — every query filters by `user_id`.
- **Migrations** — always generate one for a schema change, review the
  autogenerated file, test `alembic upgrade head`, and never edit an applied
  migration; add a new one instead.
- **Never commit secrets** — use `.env` files (gitignored). No keys, keystores,
  certs or service-account JSON in the tree.
- **Ask via the question tool** if your agent harness has one, rather than
  asking in prose.
- **Link Vicoa tasks** — whenever you mention a task (such as `VIC-12`) in a
  chat reply, task description or task comment, write it as a link that opens
  the task: `[#VIC-12](/dashboard/tasks/<task-uuid>)`. The URL must be exactly
  that relative path with the task's UUID: with `VIC-12` in the URL or a host
  in front, the app doesn't treat it as an in-app task link. Take the UUID from
  context (the `id:` line of a `#` reference) or from
  `vicoa task get VIC-12 --json` (`id`). Never guess it; if the lookup fails,
  write the plain identifier. Don't put the link in backticks or a code block,
  where it isn't clickable. Repo files, commit messages, PRs, issues and
  anything sent outside Vicoa keep the plain identifier.
- **Don't credit other products** — if you looked at another product for
  design, behavior or implementation precedent, never name it in a PR title or
  body, commit message, issue, code comment, docstring, changelog or doc, here
  or in any other repo you open a PR against. Describe the change on its own
  merits; if you reused a template, say "follows the usual pattern" or point at
  prior art in this repo. Keep what you learned out of this tree. Before opening
  a PR, scan its title, body, commit messages and diff for the names you drew
  on. Integrating with a product, such as a supported coding agent, is not a
  reference and may be named.
- **Mind the blast radius** — see the next section before killing processes
  or touching services, ports, or files you did not create.
- **Bring your session along when you move into a worktree** — Vicoa files a
  session under the folder it was started in, so if you create or switch to a
  git worktree mid-session, re-file the session there or the app keeps showing
  it under the main checkout (and resumes it there):

  ```bash
  vicoa session update "$VICOA_AGENT_INSTANCE_ID" --worktree <branch>
  ```

  `<branch>` is the worktree's checked-out branch (the main checkout's branch
  moves it back). `VICOA_AGENT_INSTANCE_ID` is set when you run under Vicoa;
  otherwise find the id with `vicoa session ls --active` (plain `session ls`
  also lists finished sessions). Run it on the session's machine — it resolves
  the worktree with local git.

## Shared machine: blast radius

This machine also runs other agent sessions, the Vicoa desktop app (daemon +
a renderer titled `next-server (v15.x)`, same as any `next dev`), a shared dev
backend and DB, and other sessions' dev servers. Only touch what you created:

- Kill by PID, only processes you started. Never `pkill -f`, `killall`,
  `pgrep … | xargs kill`, `lsof -ti :<range> | xargs kill`, `vicoa stop …`.
  (macOS `pkill`: options after the pattern become extra patterns —
  `pkill -f X -u nick` also kills everything matching `nick`.)
- Pick your own port (`PORT=3003`) and verify it with `lsof`; don't
  `pnpm build` beside a running `pnpm dev`; don't restart the shared backend
  (`dev-stop.sh`, `docker compose down -v`) or downgrade the shared DB.
- No `git reset --hard` / `clean -fdx` / `push --force` / worktree removal,
  and no `rm -rf`, outside your own branch and paths.

If you can't list a command's targets by hand, print them first and ask.

## Extension points (why some code looks indirect)

Vicoa's hosted service adds closed features — billing and payment processing — as a separate overlay package that is not part of this
repository. The open code must never depend on it, so a few seams exist:

- `backend/src/shared/hooks.py` — additive hook registry (user-created,
  user-delete, app setup, lifespan, capability, plan limits). The core declares
  hooks; something else may register into them. The capability registry is how
  seat gating stays out of the open code: the core calls
  `check_capability(db, payer_id, "collab.team_seat" | "collab.grant_write", ctx)`
  before a metered collaboration action; an empty registry allows, so
  self-hosting is unmetered, and a denial becomes `402`.
- `backend/src/shared/limits.py` — the numeric half of the same seam, for
  plan-capped resources (machines and automations today). **The core
  counts, the overlay prices**: the core declares each `LimitedResource` and how
  to count it, and `hooks.plan_limits` is the single hook the overlay answers
  with this user's numbers. No hook registered ⇒ every resource unlimited, so
  the open build is unmetered. Adding a resource is a `register_resource(...)`
  plus one `limits.check_limit(db, user_id, key)` at the creation site — no
  migration while the resource is a count of rows the user already owns, and no
  client change, because clients read `GET /limits` instead of carrying a number
  of their own. A resource that meters *consumption* (minutes of something, say)
  would be the one that needs storage of its own, since there is no row to
  count. The check is `used + requested > limit`, i.e. additive only: an
  account already over a cap keeps everything it has.
- `backend/src/shared/access.py` — the one access resolver (project-anchored
  grants, teams, session shares). Dashboard routers pass `sharing=True` into the
  query layer; the agent-facing `servers` routers and the CLI stay owner-only —
  that is an invariant, not a TODO. `backend/src/backend/tests/test_authz_matrix.py`
  must be extended for any new dashboard route that carries a project/task/session id.
- `backend/src/backend/main.py` — a guarded optional import
  (`importlib.util.find_spec("cloud")`). Absent overlay → the log line
  `Cloud overlay absent; running open-source core`, and everything else runs
  normally.
- `backend/Dockerfile` — `BASE_DIR` / `OVERLAY_SRC` build args. Both default to
  the plain open build (`OVERLAY_SRC` points at an empty directory), so
  `docker build backend/` needs no arguments.
- Vicoa-specific strings (support inbox, mailing-list name) are read from env,
  with generic defaults.

When you touch these files, keep the rule: **the open build must work with the
overlay absent, and no file may import it unconditionally.**

## Code review checklist

- [ ] Backend: migration included for schema changes
- [ ] Backend: type hints on all functions
- [ ] Backend: every query scoped by `user_id`
- [ ] Web: TypeScript types defined; loading/error states handled
- [ ] Web and mobile: what comes, goes or moves is animated both ways, and
      nothing plays on load (**Motion** in each `AGENTS.md`)
- [ ] Mobile: `FFAppState` updated where needed
- [ ] No hardcoded secrets; auth checks in place
- [ ] Open build still boots with no overlay present
