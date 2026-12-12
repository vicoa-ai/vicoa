# Install a skill from a git repository

Lanes: cli, compat (`lanes.sh` for `vicoa/rpc/skills_ops.py`; a daemon change, driven through this web screen)

## Path
1. Open `/dashboard/skills` -> the machine picker at the top right shows the selected machine.
2. Open the picker (the button with the monitor icon) and choose the machine -> its agents' skill tabs load.
3. New Skill -> Install from a Git repository -> the "Install a skill" dialog.
4. Fill "Git repository URL" (`#skill-url`), optionally "Subdirectory" (`#skill-subdir`), then Install -> on success the dialog closes and the skill shows in the grid; on an error code the dialog stays open with its message.

## Preconditions
A machine with the agent installed: `fake-machine.sh up NAME claude=10` (the Claude tab needs `claude` among its agents). A `file://` URL of a bare repo on this Mac works: the fake has no network past loopback, but git reads local paths.

## Evidence
`rpcCalls('install-skill')` gives each answer and its timing within one page load. What landed is in the fake's HOME: `$PREVIEW_STATE/fake/NAME/home/.claude/skills/<name>/` (Codex installs go to `.agents/skills/`). Run the released daemon beside head's with `fake-machine.sh up old --client <released checkout>` to compare the two on one stack.

## Gotchas
- With no skills installed there are two matches for "New Skill": the header's button and the empty state's "New skill". Take the first (2026-12-12).
- The web numbers rpc requests `r1, r2, ...` again on every page load, and `rpcCalls` pairs calls and answers by that id across all loads, so after a `go()` a call can show the answer to another load's call with the same id (a negative `ms` gives it away). Keep one page load per flow, or pair answers from `frames` by a request id seen after the call (2026-12-12).
