# The `/` menu of a composer

Lanes: web, ios, compat (`lanes.sh` for `vicoa/rpc/command_index.py`)

## Path
1. Open a session, click the message box, type `/` -> the commands of that session's agent, above the box.
2. `/dashboard/sessions/new?machineId=ID&directory=PATH&agent=copilot`, type `/` -> the picked agent's list; switch agent with the "Agent" button.
3. `/dashboard/automation?automation=ID`, empty the prompt, type `/` -> the list of the agent the automation runs, or of the session it runs in.

## Preconditions
A machine (`fake-machine.sh up NAME --agents claude,copilot claude=20`) and a git repo in its HOME.
- **Claude and Codex** are read from folders: put `.claude/commands/ship.md` in the repo. A session row with `machine_id`, `project` and `session_config` is enough, so seed it.
- **Any other agent** is listed only after it announced its commands in that repo. Run the real runner with a stand-in agent: `python -m integrations.headless.generic_acp --agent copilot --agent-command BIN --api-key KEY --base-url $PREVIEW_SERVER --project-path REPO --session-id UUID --prompt hello`, with `HOME` set to the fake's HOME, `PYTHONPATH` to the checkout's `backend/src` and `KEY` from `$PREVIEW_STATE/fake/NAME/key`. `BIN` speaks ACP on stdio: it answers `initialize`, `session/new` and `session/prompt`, and sends an `available_commands_update`.

- **The app's own** (`/model`, `/effort`, `/permissions`, `/plan`, `/usage`, `/new`, `/fork`, `/rename`) are listed only where they can run: the config ones need a session whose agent is live, which a fake machine can't give. Seed the session without a `machine_id` for those, and with one for `/usage`.

## Evidence
The rows are `button > span.font-mono` in the panel. `rpcCalls('scan-commands')` gives the `agent_type` and `cwd` asked for, and the answer. The saved lists are in `$PREVIEW_STATE/fake/NAME/home/.vicoa/agent_commands`.

## Gotchas
- In a chat, Enter sends the highlighted command at once and Tab fills it in; on the other two surfaces both fill it in (2026-12-17). The app's own run on either key and send nothing (2026-12-24).
- Codex's `/compact`, `/review` and `/goal` come from the machine's daemon, so they show only when that daemon runs this code. `scripts/dev-up.sh` keeps a daemon another checkout already started; a skill called `review` takes that row (2026-12-24).
- Scroll the model list with the pointer over it, away from the ticked row: it has to stay where you left it (2026-12-24).
- The first `/fork` or `/new` on a fresh dev server waits for its page to compile, about 5 s (2026-12-24).
- A list announced by one flow is still there for the next: put it back before comparing (2026-12-17).
- A released daemon up to 1.10.9 answers an empty list for agents other than Claude and Codex; that is not an error (2026-12-17).
