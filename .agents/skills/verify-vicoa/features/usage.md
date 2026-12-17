# Plan usage (the ring on mobile Home, the web sidebar's usage line)

Lanes: ios, web, compat (`lanes.sh` for `vicoa/rpc/provider_usage.py`)

`F`, `SP`, `I` and `T` are set as in SKILL.md, and `eval "$($SP env --repo "$T/head")"` has run.

## Path
1. ios: Home -> the ring in the top bar shows one limit; its label reads "Agent Usage: Claude Session 64% used".
2. ios: tap the ring -> the "Agent Usage" sheet: one card per account, with "Refresh usage" and "Usage settings".
3. web: any `/dashboard` page -> the line at the foot of the sidebar, a button labelled "Plan usage: ...". Click it -> the same
   cards in a popover.

## Preconditions
Machines with made-up usage. On an `--auth supabase` stack run `account.sh` first; `up` then signs in by itself.

```bash
$F up alpha --repo "$T/head" claude=64/30@ada codex=22    # percent used: session/weekly
$F up beta --repo "$T/head" claude=40@ada                 # the same Claude account: one card, the higher figures
$F up gamma --repo "$T/head" claude=82/20@grace           # a second account: two cards, each naming its machines
$F usage alpha --repo "$T/head" claude=off codex=22       # Claude now answers 401; leave a provider out to sign it out
$F up delta --repo "$T/head" --drop-cap provider-usage claude=51 codex=33   # says it is an older daemon: asked for Claude only

git worktree add --detach "$T/released" v1.10.8           # the last release that doesn't name the account
$F up old --repo "$T/head" --client "$T/released" claude=35@ada   # so its card says "old" and stays apart from ada's
```

## Evidence
Count requests at the daemon, with `requests`. `calls` lists what the daemon asked the vendor, and the daemon's 30 s cache
keeps a repeated request off that list.

```bash
$F requests alpha --repo "$T/head" | wc -l       # before and after the step; each line has a time and a provider
```

On the web, `rpcCalls('fetch-provider-usage')` in a `check` flow gives the same requests with their answers.

### Back from the background (ios)
A machine counts as offline 90 s after its last heartbeat, and a local backend answers too fast to show what a phone would.
So stay away for about 100 s and make the backend late (0.2 to 1 s), then compare the ring's label and the count.

```bash
S=$($I udid --repo "$T/head"); AXE=${AXE:-axe}
B=$(cat "$PREVIEW_STATE/backend.pid")            # paused with its children; if interrupted: kill -CONT -- "-$B"
refresh() { "$AXE" swipe --start-x 201 --start-y 300 --end-x 201 --end-y 720 --duration 0.6 --udid "$S"; sleep 4; }

refresh                                          # asks only when the last round is over 30 s old
$F requests alpha --repo "$T/head" | wc -l; "$AXE" button home --udid "$S"; sleep 98
kill -STOP -- "-$B"; xcrun simctl launch "$S" app.vicoa; sleep 0.5; kill -CONT -- "-$B"
sleep 10; $F requests alpha --repo "$T/head" | wc -l; $I tree --repo "$T/head" | grep -o 'Agent Usage: [^"]*'
```

Then, in the same shell, once with the app left just before Home's 60 s refresh timer, which can fire in the seconds before
iOS suspends the app. The timer starts with Home, so it fires at the second of the minute Home logged its first load:

```bash
T0=$(date '+%Y-%m-%d %H:%M:%S'); xcrun simctl terminate "$S" app.vicoa; xcrun simctl launch "$S" app.vicoa; sleep 10
AT=$(xcrun simctl spawn "$S" log show --start "$T0" --style compact \
  --predicate 'eventMessage CONTAINS "HomeModel: Loading state changed"' | grep -oE '[0-9]{2}\.[0-9]{3}' | head -1)
before_timer() { python3 -c 'import sys, time; time.sleep((float(sys.argv[1]) - float(sys.argv[2]) - time.time()) % 60)' "$AT" "$1"; }

before_timer 10; refresh
before_timer 2.6; $F requests alpha --repo "$T/head" | wc -l; "$AXE" button home --udid "$S"; sleep 98
xcrun simctl launch "$S" app.vicoa; sleep 10
$F requests alpha --repo "$T/head" | wc -l; $I tree --repo "$T/head" | grep -o 'Agent Usage: [^"]*'
```

## Gotchas
- `--client` runs releases from v1.10.3 on; for an older one `up` stops and names the function it misses (2026-12-17).
- A released daemon on the preview still reports the version installed in the preview's virtualenv (2026-12-17).
- After `usage NAME claude=off` the app keeps the last figures on screen, so the 401 shows only in `calls` (2026-12-17).
- In both return checks the last round must be under 2 minutes old on return: after that the app asks again, as it should.
