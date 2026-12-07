---
name: verify-vicoa
description: Prove a Vicoa change works in the running product, on the surfaces the change touches, and report a verdict with evidence (PASS, PASS+NOTES, FAIL or INCONCLUSIVE). Use after building a change to check your own work, as an independent verifier of someone else's change at an exact commit, or to put a branch into a state a person can click through. Covers the REST API, the CLI, the web dashboard in a headless browser, and the mobile app on an iOS simulator (Xcode 27 Device Hub) or an Android emulator.
---

# verify-vicoa

Tests show the code does what its author meant. This skill shows that a user's
path works on the real stack built from one exact commit: its backend, realtime
server and web, its CLI, its mobile build.

- **Invented data only.** Never production, never the shared dev database, never
  a server, simulator or emulator you did not start. Stop only what you started.
- **Verify only what the change touches** (step 1). Name every lane you skip, and why.
- **A check that could not run is INCONCLUSIVE**, never PASS.

Before you drive a feature, read its note in [features/](features/README.md) if
there is one.

## 1. Pick the lanes

```bash
scripts/lanes.sh [BASE [HEAD]]        # default: merge-base with origin/main, and HEAD
scripts/lanes.sh --why BASE HEAD      # with the paths behind each lane
```

It prints `api`, `cli`, `web`, `ios`, `android`, `desktop` or `compat`, one
per line, from the changed paths. Nothing printed (docs, tests, CI, a release's version
bump) means there is nothing to drive. The task's contract may add a lane, for
example a backend field the web renders; say why. Nothing else adds one.

## 2. Check out the exact commits

Never verify in the author's working tree. Give each commit its own detached
worktree, so what you run is exactly what lands:

```bash
git fetch origin main
git worktree add --detach "$T/head" <head-sha>
git worktree add --detach "$T/base" "$(git merge-base origin/main <head-sha>)"   # bug fixes only
```

- **A bug fix:** run the same flow on base first. It must fail there the way the
  report says, then pass on head. If it passes on base, the flow never reaches
  the bug: the verdict is INCONCLUSIVE until the flow is fixed.
- **New behaviour:** skip base, and say so.
- One stack at a time: take base down before head comes up.

## 3. Drive each lane

### The stack (every lane but desktop)

```bash
SP=<this repo>/.agents/skills/stack-preview/scripts/stack-preview.sh
$SP up --provider local --repo "$T/head"    # Postgres, servers and web on 127.0.0.1, owner Ada
eval "$($SP env --repo "$T/head")"          # PREVIEW_URL, PREVIEW_BACKEND, PREVIEW_SERVER, DATABASE_URL, ...
$SP status --repo "$T/head"                 # the doctor: every service up
```

`--provider local` opens no tunnel; nothing leaves the machine. stack-preview
needs a backend virtualenv: the checkout's `backend/.venv`, or
`VICOA_PREVIEW_PYTHON=<python>` from one with the same dependencies (a change
to `backend/pyproject.toml` needs its own). Seed what the flow needs as in
stack-preview's SKILL.md, step 2; an empty dashboard verifies nothing.

### api

Act as the user, then read the result back a second way:

```bash
TOKEN=$($SP token owner --repo "$T/head")
curl -sS -H "Authorization: Bearer $TOKEN" "$PREVIEW_BACKEND/api/v1/..."
psql "$DATABASE_URL" -c 'select ...'        # the read-only second view
```

Under `--auth supabase` (the mobile lanes) there is no `token owner`: the
verification account's token is `scripts/account.sh token --repo "$T/head"`.

### cli

```bash
scripts/cli.sh --repo "$T/head" task ls --json
```

Runs that checkout's own `vicoa` CLI against its preview, with an API key it
mints for Ada and a throwaway HOME (your `~/.vicoa` is never touched). The CLI
talks to the agent-facing server, as in production; read what it wrote back
through `$PREVIEW_BACKEND` with the user token. A daemon change (the machine
daemon, `vicoa/rpc/`) has no driver here yet: drive what the CLI reaches and
mark the rest NOT VERIFIED.

### web

```bash
$SP check --repo "$T/head" --script "$PREVIEW_STATE/flow.mjs"
```

Signed in as Ada in headless Chromium. The flow asserts on text and locators and
throws when the page is in the wrong state, so exit 1 is a FAIL; return the
values you assert on. Add `--shot` only where there is something to see (a
layout, a new screen), `--viewport 390x844` for a phone width. Flows live in the
state dir, never in the repo.

### ios

```bash
I=scripts/ios.sh
$SP up --provider local --auth supabase --repo "$T/head"   # the app signs in only with Supabase
scripts/account.sh --repo "$T/head"   # the verification account's users row, before it signs in
$I boot --repo "$T/head"       # a new simulator (newest iOS, an iPhone); opens Device Hub
$I build --repo "$T/head" --url "$PREVIEW_URL" --env-json <file with SUPABASE_URL, SUPABASE_ANON_KEY>
$I install --repo "$T/head"    # fresh install (Keychain reset) and launch
$I doctor --repo "$T/head"     # simulator, built = head, URL compiled in, installed, backend, Device Hub, axe
$I tree --repo "$T/head"       # what is on screen: labels and frames, as JSON
U=$($I udid --repo "$T/head")
"${AXE:-axe}" tap --label "<label>" --udid "$U"      # or -x X -y Y, a frame's centre from tree
printf '%s' "$VERIFY_SUPABASE_EMAIL" | "${AXE:-axe}" type --stdin --udid "$U"
$I shot <name> --repo "$T/head" --out <evidence dir>
```

- The build passes `VICOA_API_URL` and `VICOA_WS_URL` (see
  `apps/mobile/lib/custom_code/actions/vicoa_api_config.dart`). A debug build
  without them talks to production. `doctor` fails on a production URL, and
  checks the preview URL is compiled into the app: a signed-out app calls no
  backend, so this is the proof before sign-in.
- `build` records the commit it built. With uncommitted changes under
  `apps/mobile` that is `<sha>+dirty.<hash>`: fine for checking your own work,
  never for a verdict. Edit a change after building and `doctor` says the build
  is stale.
- The first build of a checkout takes about 8 minutes (CocoaPods); later ones
  are faster.
- Sign in with the verification account in `VERIFY_SUPABASE_EMAIL` and
  `VERIFY_SUPABASE_PASSWORD`, never a real person's. Supabase is identity only:
  the data stays in the preview's database. Without `account.sh` first, every
  request after sign-in gets a 503 (see stack-preview's SKILL.md, step 2).
- The sign-in path: "Continue with Email", then the text "Already have an
  account? Sign in" (tap its frame centre), the "Email address" and "Password"
  fields, "Sign In". Type secrets with `--stdin`, never as an argument.
- The first keyboard on a new simulator shows a "slide to type" tip, and what
  you type while it shows is lost. After tapping the first field, read the
  tree; if a "Continue" button sits above the keyboard, tap it, then type.
  Check each field's value in the tree before submitting (a password field
  reads back as dots, one per character).
- Xcode 27 drives simulators through Device Hub; `boot` and `tree` start it.
  Without it, `axe describe-ui` fails with "Timed out creating the simulator
  remote automation session".
- **Taps and typing need AXe 2 or later on Xcode 27.** With 1.x, `axe tap`
  reports success and nothing happens; `doctor` then says `input=read-only`,
  and only what reading the screen, screenshots and deep links reach can be
  verified. Point `AXE` at a newer `axe` if the one on PATH is older.
- `build` refuses under 5 GiB free, and writes only inside the checkout
  (`apps/mobile/build/dd`, `build/modcache`, about 4 GB), never Xcode's shared
  DerivedData or module cache; it stops itself below 2.5 GiB free. `clean`
  deletes those folders.
- A build can fail with `Cannot find type 'RustBuffer'` in the Superscript pod.
  It is the pod's build order, not the change: on 2026-12-06 it failed twice
  and passed on the third try with nothing changed. Build again.
- Flutter: `--label` can hit a card's inner text without selecting the card;
  tap the card's frame centre from `tree`. `xcrun simctl push` tests what a
  notification tap does, never delivery.

### android

```bash
A=scripts/android.sh
$A boot --repo "$T/head"       # an emulator from an existing AVD, read-only, on its own port
$A build --repo "$T/head" --url "$PREVIEW_URL" --env-json <file>
$A install --repo "$T/head"
$A doctor --repo "$T/head"     # the same checks as ios, for the emulator
$A tree --repo "$T/head"       # uiautomator dump (XML)
$A tap X Y --repo "$T/head"     # a node's centre, from its bounds in tree
printf '%s' "$VERIFY_SUPABASE_EMAIL" | $A text - --repo "$T/head"
$A shot <name> --repo "$T/head" --out <evidence dir>
```

The app maps `localhost` and `127.0.0.1` to `10.0.2.2`, the emulator's route to
the host, so the same `--url` works. The open tree has no
`android/app/google-services.json` (it is gitignored); pass one with
`--google-services FILE`: `build` copies it in only where git ignores it, and
removes it after the build. A debug APK builds in about 2 minutes. Sign-in
is the same path as on iOS, after the same `account.sh`; the fields are
`EditText` nodes found by their `hint`.

### compat

`lanes.sh` prints `compat` when the change touches a shape that released
clients read. People run an older app and an older CLI or daemon for weeks
after a deploy, so the last release of each client that reads it runs against
head as well:

| Changed | Read by | Its last release |
|---|---|---|
| `backend/src/backend/api/` | the mobile app | `git log -1 --format=%H --grep='^chore(mobile): bump to' origin/main` |
| `backend/src/servers/{api,mcp,fastapi_server}/` | the CLI and the daemon | `git tag --list 'v[0-9]*' --sort=-v:refname \| head -1` |
| `backend/src/protocol/`, `backend/src/vicoa/rpc/` | the daemon | the same tag |

```bash
git worktree add --detach "$T/released" <that commit or tag>
scripts/cli.sh --repo "$T/head" --client "$T/released" <the commands that reach the change>
$I build --repo "$T/released" --url "$PREVIEW_URL" --env-json <file>   # then install and drive it as above
```

- Head's stack, the released client: drive what the old client does with the
  changed shape, and check what head's own client sees of the same data.
- An app release older than the `VICOA_API_URL` define cannot be pointed at a
  preview (`doctor` says `compiled_url=no`): the app's compat line is
  INCONCLUSIVE.
- The daemon's RPC has no driver yet: a change there is NOT VERIFIED for the
  daemon.
- Adding a field or an endpoint is safe for old clients. Removing or renaming
  one, making one required, or changing what a value means is a FAIL unless the
  released client is shown to cope.

### desktop

Not covered yet: mark it NOT VERIFIED, with why.

## 4. The verdict

```
VERDICT: PASS | PASS+NOTES | FAIL | INCONCLUSIVE
head: <sha>    base: <sha> | skipped: <why>
lanes: <run>; skipped: <lane>: <why>
1. <Done-when line>: PASS | FAIL | INCONCLUSIVE: <what you did> -> <what you saw> (<evidence>)
2. ...
compat: <client>@<release>: PASS | FAIL | INCONCLUSIVE | NOT VERIFIED: <what it did against head> | none: no compat lane
base: <the flow on base: failed as the report says | skipped: why>
author's claims: <each claim in the author's evidence>: confirmed | not reproduced | not checked (why)
notes: <what does not block, a feature note that was wrong or missing included>
```

- **FAIL only on what you can show at head:** a run that fails, a bug a user
  would hit, a doc the change made wrong. A problem base already has is a note,
  unless the change copies it or newly reaches it.
- **PASS** needs every line to pass, every lane it names run live, and every
  claim of the author's checked.

## 5. As an independent verifier

You get the repo, the head SHA, the contract (Done when and Probe) and the
author's evidence. You did not write the code.

1. Your own worktrees (step 2), never the author's.
2. Drive the lanes from the contract first, then check each claim in the
   author's evidence against what you saw.
3. Report; don't fix. Write nothing outside your worktrees, state dirs and
   evidence dir.
4. A verdict covers one SHA. After a rebase, an equal `git patch-id` at both
   SHAs keeps it; otherwise re-run the lines the new commits reach.

## 6. Clean up

Stop what you started and keep the evidence:

```bash
$I down --repo "$T/head"; $I clean --repo "$T/head"    # the simulator, then the build's private caches
$A down --repo "$T/head"; $A clean --repo "$T/head"
$SP down --repo "$T/head"                                # and base, if you ran it
git worktree remove "$T/head"; git worktree remove "$T/base"
```

Evidence goes to the directory you pass with `--out`, never into a worktree you
are about to remove.
