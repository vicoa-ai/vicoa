"""``vicoa worktree`` — make a worktree for a session, remove one with its
sessions, or run a worktree's committed lifecycle commands by hand.

    vicoa worktree new [NAME] [--path DIR] [--no-setup] [--no-session]
    vicoa worktree remove NAME|DIR [--path DIR] [--force] [--keep-sessions]
    vicoa worktree setup [PATH] [--trust] [--dry-run] [--force]

``new`` is how an agent on a task moves its work into a worktree: a task
session starts in the folder as it is, and the task brief tells the agent to
make one when the work changes code (``shared/task_dispatch_prompts.py``). It
makes the worktree where the daemon makes one for a new session, runs the
setup behind the daemon's trust gate, and files the running session under it
(``vicoa session update --worktree``), so one command does all three for any
agent.

``remove`` is the app's Delete worktree from a terminal: it archives the
sessions filed under the worktree, runs its teardown behind the same trust
gate, and removes the checkout, keeping the branch. A plain ``git worktree
remove`` does only the last step and leaves those sessions open, filed under
a folder that no longer exists; naming a worktree that is already gone still
archives them.

``setup``: the daemon runs a repo's ``worktree.setup`` (``.vicoa/config.json``
/ root ``vicoa.json``) when it creates a worktree for a new session. This is the
terminal-side entry point for everything else: re-running after a failure,
trying a config you are editing, or an agent bringing up a bare worktree the
setup was skipped in (an untrusted repo spawned from the phone). Machine-local
— it needs no login and no running daemon — and it writes the same run record
the daemon does, so the dashboard's setup badge reflects a CLI run too.

Trust: typing ``setup`` is consent for this run, exactly like typing the
commands yourself, so there is no gate here; every command is echoed before it
runs. ``--trust`` additionally records the repo's setup and teardown commands,
as they are now, as trusted, so the daemon auto-runs them for new worktrees
until either changes.
"""

from __future__ import annotations

import os
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any

from vicoa.constants import DEFAULT_API_URL

if TYPE_CHECKING:
    from vicoa.rpc.worktree_setup import HookResult, SetupEvent


def _resolve_checkout(path: str) -> tuple[str, str] | None:
    """``(worktree_root, source_repo)`` for the git checkout containing ``path``.

    A linked worktree's source repo is the main checkout — the parent of the
    shared common dir — which is where the daemon reads the committed config
    from too. A main checkout (git-dir == common-dir; also every submodule) is
    its own source. ``None`` when ``path`` is not inside a git checkout.
    """
    target = os.path.abspath(os.path.expanduser(path))
    try:
        proc = subprocess.run(
            [
                "git",
                "-C",
                target,
                "rev-parse",
                "--git-dir",
                "--git-common-dir",
                "--show-toplevel",
            ],
            capture_output=True,
            check=False,
            timeout=10,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0:
        return None
    lines = proc.stdout.decode("utf-8", errors="replace").splitlines()
    if len(lines) < 3:
        return None
    git_dir, common_dir, toplevel = (line.strip() for line in lines[:3])

    def _resolve(raw: str) -> str:
        return os.path.normpath(os.path.join(target, raw))

    worktree_root = _resolve(toplevel)
    if _resolve(git_dir) == _resolve(common_dir):
        return worktree_root, worktree_root
    return worktree_root, os.path.dirname(_resolve(common_dir))


def _run_in_flight(status: dict[str, Any]) -> bool:
    """A recorded run counts as in flight only while it could still be alive.

    A daemon that died mid-run leaves ``running`` behind forever; past the
    engine's whole-hook budget nothing can still be executing it.
    """
    from vicoa.rpc.worktree_setup import DEFAULT_TOTAL_TIMEOUT_S

    if status.get("status") != "running":
        return False
    started = status.get("started_at")
    if not isinstance(started, (int, float)):
        return True
    return (time.time() - started) < DEFAULT_TOTAL_TIMEOUT_S


def _echo_event(event: SetupEvent) -> None:
    """Show a hook run in the terminal: each command, its output, a failure."""
    if event.type == "command_started":
        print(f"$ {event.command}", flush=True)
    elif event.type == "output" and event.chunk:
        stream = sys.stderr if event.stream == "stderr" else sys.stdout
        stream.write(event.chunk)
        stream.flush()
    elif event.type == "command_completed":
        ok = event.exit_code == 0 and not event.timed_out and not event.aborted
        if not ok:
            why = (
                "timed out"
                if event.timed_out
                else "aborted"
                if event.aborted
                else f"exit {event.exit_code}"
            )
            print(f"→ {why}", flush=True)


def _execute_setup(
    worktree_root: str, source_repo: str, commands: list[str], branch: str
) -> HookResult | None:
    """Run ``commands`` in ``worktree_root``, echoing each and streaming its
    output, and write the run record the dashboard's setup badge reads.
    ``None`` when interrupted (Ctrl-C), else the run's result."""
    from vicoa.rpc.worktree_setup import SetupRunRecorder, run_commands

    recorder = SetupRunRecorder(
        worktree_path=worktree_root, source_repo=source_repo, commands=commands
    )

    def on_event(event: SetupEvent) -> None:
        recorder(event)
        _echo_event(event)

    # The engine runs on a worker so Ctrl-C reaches us here and turns into a
    # cooperative abort — the children sit in their own process group and
    # would otherwise keep running after the CLI died.
    abort = threading.Event()
    outcome: list[HookResult] = []

    def _work() -> None:
        outcome.append(
            run_commands(
                commands,
                hook="setup",
                worktree_path=worktree_root,
                source_repo=source_repo,
                branch_name=branch,
                on_event=on_event,
                abort=abort,
            )
        )

    worker = threading.Thread(target=_work, daemon=True)
    worker.start()
    try:
        while worker.is_alive():
            worker.join(timeout=0.2)
    except KeyboardInterrupt:
        print("\nInterrupted — stopping setup…", file=sys.stderr)
        abort.set()
        worker.join(timeout=10)

    if not outcome:
        recorder.fail("interrupted")
        return None
    recorder.finish(outcome[0])
    return outcome[0]


def _cmd_setup(args) -> int:
    from vicoa.rpc.worktree_setup import (
        current_branch,
        read_committed_config,
        read_setup_status,
    )
    from vicoa.rpc.worktree_trust import grant_repo_trust, is_repo_trusted

    resolved = _resolve_checkout(args.path or ".")
    if resolved is None:
        print(
            f"error: {args.path or '.'} is not inside a git checkout", file=sys.stderr
        )
        return 2
    worktree_root, source_repo = resolved

    config = read_committed_config(source_repo)
    commands = config.setup
    if not commands:
        print(
            f"Nothing to run: {source_repo} has no worktree.setup in "
            ".vicoa/config.json or vicoa.json."
        )
        return 0

    if args.dry_run:
        print(f"Would run in {worktree_root} (config from {source_repo}):")
        for i, cmd in enumerate(commands, start=1):
            print(f"  {i}. {cmd}")
        return 0

    status = read_setup_status(worktree_root)
    if _run_in_flight(status) and not args.force:
        step = next(
            (c for c in status.get("commands", []) if c.get("status") == "running"),
            None,
        )
        where = f" (step {step['index']}/{status.get('total')})" if step else ""
        print(
            f"error: a setup run is already in progress for this worktree{where}. "
            "Wait for it to finish, or pass --force to run alongside it.",
            file=sys.stderr,
        )
        return 1

    if args.trust:
        # The grant covers the setup that runs below and the teardown read with
        # it; teardown isn't echoed by the run, so list it here.
        teardown = config.teardown
        grant_repo_trust(
            source_repo, setup_commands=commands, teardown_commands=teardown
        )
        print(
            f"Trusted {source_repo}: new worktrees from it will set up automatically "
            "until its worktree commands change."
        )
        if teardown:
            print("Its teardown, which runs when a worktree is removed:")
            for i, cmd in enumerate(teardown, start=1):
                print(f"  {i}. {cmd}")

    branch = current_branch(worktree_root)
    print(f"Worktree: {worktree_root}")
    if source_repo != worktree_root:
        print(f"Source:   {source_repo}")
    if branch:
        print(f"Branch:   {branch}")
    print()

    started = time.monotonic()
    result = _execute_setup(worktree_root, source_repo, commands, branch)
    if result is None:
        return 130
    elapsed = time.monotonic() - started

    if result.ok:
        n = len(result.results)
        print(f"\nSetup done: {n} command{'s' if n != 1 else ''} in {elapsed:.1f}s.")
        if not is_repo_trusted(source_repo):
            print(
                "Note: this repository's worktree commands aren't trusted on this "
                "machine, or changed since they were, so new worktrees won't run "
                "setup automatically. Re-run with --trust to allow that."
            )
        return 0

    failed = result.failed_result
    if result.aborted:
        return 130
    if failed is None:
        return 1
    index = result.results.index(failed) + 1
    print(
        f"\nSetup failed at step {index}/{len(commands)}: {failed.command}",
        file=sys.stderr,
    )
    return failed.exit_code if failed.exit_code else 1


def _api_key(args) -> str | None:
    """The Vicoa API key to use: ``--api-key``, ``VICOA_API_KEY``, or the
    stored credential. ``None`` when there is none (not signed in)."""
    from vicoa.commands._api import _load_stored_api_key

    base_url = getattr(args, "base_url", None) or DEFAULT_API_URL
    return (
        getattr(args, "api_key", None)
        or os.environ.get("VICOA_API_KEY")
        or _load_stored_api_key(base_url)
    )


def _file_session(args, session_id: str, branch: str) -> str | None:
    """File the session under the new worktree, as ``vicoa session update
    --worktree`` does: its sidebar group and its next resume (and the task's
    later sessions) follow the folder. ``None`` when done, else why not."""
    from vicoa.commands._api import RequestError, request
    from vicoa.commands.instance import _resolve_worktree_move

    api_key = _api_key(args)
    if not api_key:
        return "no Vicoa API key found"
    try:
        body = _resolve_worktree_move(
            args, api_key, session_id, branch, raise_on_error=True
        )
        updated = request(
            args,
            api_key,
            "PATCH",
            f"/api/v1/agent-instances/{session_id}",
            json=body,
            raise_on_error=True,
        )
    except (ValueError, RequestError) as exc:
        return str(exc)
    except SystemExit:
        # `request` exits on a transport error or a 401, having said why on
        # stderr. The worktree exists by now, and exiting non-zero would read
        # as "no worktree": an agent would make another one.
        return "the Vicoa server could not be reached"
    if not isinstance(updated, dict) or updated.get("project") != body["project"]:
        return "the server predates moving a session to a worktree"
    return None


def _cmd_new(args) -> int:
    from vicoa.rpc.worktree_ops import create_worktree
    from vicoa.rpc.worktree_setup import current_branch, read_committed_config_commands
    from vicoa.rpc.worktree_trust import trusted_commands

    start = os.path.realpath(os.path.expanduser(args.path or "."))
    resolved = _resolve_checkout(start)
    if resolved is None:
        print(
            f"{start} is not inside a git repository, so it has no worktrees: "
            "work in it as it is.",
            file=sys.stderr,
        )
        return 1
    checkout, source_repo = resolved
    if checkout != source_repo:
        # A worktree already. Forking another off it is rarely what an agent
        # on a task means; pointing --path at the main checkout still does it.
        branch = current_branch(checkout) or os.path.basename(checkout)
        print(f"Already in worktree {branch}, so nothing was made. Work here:")
        print(start)
        return 0

    created = create_worktree(start, name=args.name, suffix_if_taken=True)
    error = created.get("error")
    if error:
        reason = {
            "invalid_name": f"'{args.name}' is not a valid branch name",
            "not_a_repo": f"{start} is not inside a git repository",
        }.get(str(error), str(error))
        print(f"error: couldn't make a worktree: {reason}", file=sys.stderr)
        return 1
    path, branch = str(created["path"]), str(created["branch"])
    # A session in a subfolder of the repo (`repo/apps/web`) works in the same
    # subfolder of the worktree, as the daemon starts one.
    subdir = os.path.relpath(start, str(created["repo_root"]))
    work_dir = path if subdir in ("", ".") else os.path.join(path, subdir)
    taken = f" ({args.name} was taken)" if args.name and branch != args.name else ""
    print(f"Made worktree {branch}{taken} off {source_repo}.", flush=True)

    session_id = None if args.no_session else os.environ.get("VICOA_AGENT_INSTANCE_ID")
    if session_id:
        problem = _file_session(args, session_id, branch)
        if problem:
            print(
                f"Couldn't file this session under it ({problem}). Run "
                f'`vicoa session update "$VICOA_AGENT_INSTANCE_ID" --worktree {branch}`.',
                file=sys.stderr,
            )
        else:
            print("Filed this session under it.")

    commands = read_committed_config_commands(source_repo, "setup")
    trusted = trusted_commands(source_repo) if commands and not args.no_setup else None
    if commands and args.no_setup:
        print(f"Setup skipped. Run `vicoa worktree setup {path}` to run it.")
    elif commands and (trusted is None or trusted.setup != commands):
        # The daemon's gate: a repo's setup is arbitrary shell, and only the
        # commands the user approved on this machine run without being asked.
        print(
            "Setup not run: this repository's worktree commands aren't trusted on "
            "this machine, or changed since they were. Run "
            f"`vicoa worktree setup {path}` to run it."
        )
    elif commands:
        print()
        result = _execute_setup(path, source_repo, commands, branch)
        if result is None:
            print(f"Setup interrupted. Run `vicoa worktree setup {path}` to finish it.")
        elif not result.ok:
            failed = result.failed_result
            step = result.results.index(failed) + 1 if failed else len(commands)
            print(
                f"Setup failed at step {step}/{len(commands)}. Fix it, then run "
                f"`vicoa worktree setup {path}`.",
                file=sys.stderr,
            )
        else:
            print("Setup done.")

    print()
    print("Work in:")
    print(work_dir)
    return 0


# ── remove ────────────────────────────────────────────────────────────────────


def _within(path: str, folder: str) -> bool:
    """Whether ``path`` is ``folder`` or inside it; both in the same form."""
    folder = folder.rstrip("/\\")
    return path == folder or path.startswith((folder + "/", folder + "\\"))


def _session_is_under(
    item: dict[str, Any],
    *,
    display_path: str | None,
    label: str,
    main_display: str,
    machine_id: str | None,
) -> bool:
    """Whether a session is filed under the worktree.

    Its folder (``project``, home-collapsed like ``display_path``) is the
    worktree's checkout or a subfolder of it; or, for a worktree whose folder
    is already gone (``display_path`` None), it carries the worktree's name
    and this repo's main checkout as its root. A session the backend files
    under another machine never matches: the same path there is another
    checkout.
    """
    on = item.get("machine_id")
    if machine_id and on and str(on) != machine_id:
        return False
    if display_path and _within(str(item.get("project") or ""), display_path):
        return True
    metadata = item.get("instance_metadata") or {}
    return (
        item.get("worktree_name") == label
        and str(metadata.get("repo_root") or "") == main_display
    )


def _open_sessions_under(
    args,
    api_key: str,
    *,
    display_path: str | None,
    label: str,
    main_display: str,
    machine_id: str | None,
) -> list[dict[str, Any]]:
    """The caller's open sessions filed under the worktree, every page of them.
    A non-2xx reply raises ``RequestError``."""
    from vicoa.commands._api import request

    found: list[dict[str, Any]] = []
    offset = 0
    while True:
        page = request(
            args,
            api_key,
            "GET",
            "/api/v1/agent-instances",
            params={"limit": 100, "offset": offset, "active_only": "true"},
            raise_on_error=True,
        )
        items = page.get("items", []) if isinstance(page, dict) else []
        found.extend(
            item
            for item in items
            if _session_is_under(
                item,
                display_path=display_path,
                label=label,
                main_display=main_display,
                machine_id=machine_id,
            )
        )
        if not items or not (isinstance(page, dict) and page.get("has_more")):
            return found
        offset += len(items)


def _find_worktree(
    ref: str, start: str
) -> tuple[dict[str, Any], dict[str, Any] | None] | str:
    """``(listing, record)`` for the worktree ``ref`` names, else an error.

    ``ref`` is a worktree's name (its branch, as the app shows it) in the repo
    at ``start``, or else a folder inside the worktree. A name the repo has no
    worktree for gives ``record`` None: it may have been removed already.
    """
    from vicoa.commands.instance import _checkout_label
    from vicoa.rpc.worktree_ops import list_worktrees

    listing = list_worktrees(start)
    if "error" not in listing:
        named = [w for w in listing["worktrees"] if _checkout_label(w) == ref]
        if len(named) > 1:
            paths = ", ".join(w["display_path"] for w in named)
            return f"'{ref}' names {len(named)} worktrees ({paths}); pass the folder."
        if named:
            return listing, named[0]
        if ref == listing.get("main_branch"):
            return (
                f"'{ref}' is the main checkout of {listing['main_display_path']}, "
                "which is never removed."
            )

    folder = os.path.realpath(os.path.expanduser(ref))
    if os.path.isdir(folder):
        resolved = _resolve_checkout(folder)
        if resolved is None:
            return f"{ref} is not inside a git checkout."
        root, source = resolved
        if root == source:
            return f"{ref} is in the main checkout of {source}, which is never removed."
        listing = list_worktrees(root)
        if "error" in listing:
            return f"{ref} is not inside a git checkout."
        for w in listing["worktrees"]:
            if os.path.realpath(w["path"]) == os.path.realpath(root):
                return listing, w
        return f"{ref} is not a worktree git knows about."

    if "error" in listing:
        return (
            f"{start} is not inside a git repository, so '{ref}' can't be looked "
            "up. Run this from the repository, or pass --path."
        )
    return listing, None


def _run_teardown(worktree_root: str, source_repo: str) -> None:
    """The worktree's teardown, as the daemon runs it before the app removes
    one: only for a repo trusted on this machine, best-effort, and never in
    the way of the removal."""
    from vicoa.rpc.worktree_setup import (
        read_committed_config_commands,
        run_worktree_teardown,
    )
    from vicoa.rpc.worktree_trust import is_teardown_trusted

    teardown = read_committed_config_commands(worktree_root, "teardown")
    if not teardown:
        return
    if not is_teardown_trusted(source_repo, teardown):
        print(
            "Teardown not run: this repository's worktree commands aren't trusted "
            "on this machine, or changed since they were."
        )
        return
    print("Running teardown:")
    try:
        result = run_worktree_teardown(
            worktree_root, source_repo, commands=teardown, on_event=_echo_event
        )
    except Exception as exc:  # noqa: BLE001 - teardown is best-effort, as in the daemon
        print(f"Teardown failed ({exc}); removing anyway.", file=sys.stderr)
        return
    if not result.ok:
        print("Teardown reported failures; removing anyway.", file=sys.stderr)


def _archive_sessions(
    args,
    api_key: str,
    sessions: list[dict[str, Any]],
) -> bool:
    """Archive each session, saying so; ``True`` when all of them were."""
    from vicoa.commands.instance import archive_session

    ok = True
    for item in sessions:
        session_id = str(item.get("id"))
        name = item.get("name") or "untitled"
        problem = archive_session(args, api_key, session_id)
        if problem:
            print(f"Couldn't archive session {session_id}: {problem}", file=sys.stderr)
            ok = False
        else:
            print(f"Archived session {session_id} ({name}).")
    return ok


def _cmd_remove(args) -> int:
    from vicoa.commands._api import RequestError
    from vicoa.commands.instance import _checkout_label, _local_machine_id
    from vicoa.rpc.worktree_ops import (
        _branch_exists,
        _refuse_unless_forced,
        remove_worktree,
        wait_for_reclaims,
    )
    from vicoa.rpc.worktree_setup import clear_setup_record

    ref = str(args.worktree)
    start = os.path.realpath(os.path.expanduser(args.path or "."))
    found = _find_worktree(ref, start)
    if isinstance(found, str):
        print(f"error: {found}", file=sys.stderr)
        return 1
    listing, record = found
    main_path = str(listing["main_path"])
    main_display = str(listing["main_display_path"])
    label = _checkout_label(record) if record else ref
    path = str(record["path"]) if record else None
    display = str(record["display_path"]) if record else None
    on_disk = path is not None and os.path.isdir(path)

    if path is not None:
        try:
            here = os.path.realpath(os.getcwd())
        except OSError:
            here = ""
        if here and _within(here, os.path.realpath(path)):
            print(
                f"error: you are inside {label}. Run this from another folder, "
                f"such as the main checkout ({main_display}).",
                file=sys.stderr,
            )
            return 1

    if on_disk and path is not None and not args.force:
        blocker = _refuse_unless_forced(Path(path))
        if blocker:
            if "modified or untracked" in blocker:
                blocker = (
                    f"{label} has uncommitted or untracked changes (`git -C "
                    f"{display} status`). Commit or stash them, or pass --force "
                    "to delete them with it."
                )
            else:
                blocker = f"{blocker}. Pass --force to remove it anyway."
            print(f"error: {blocker}", file=sys.stderr)
            return 1

    sessions: list[dict[str, Any]] = []
    if not args.keep_sessions:
        api_key = _api_key(args)
        if not api_key:
            print(
                "error: no Vicoa API key found, so the worktree's sessions can't be "
                "archived. Sign in first, or pass --keep-sessions to leave them "
                "open.",
                file=sys.stderr,
            )
            return 1
        try:
            sessions = _open_sessions_under(
                args,
                api_key,
                display_path=display,
                label=label,
                main_display=main_display,
                machine_id=_local_machine_id(args),
            )
        except RequestError as exc:
            print(
                f"error: couldn't list the worktree's sessions ({exc}). Nothing "
                "was removed.",
                file=sys.stderr,
            )
            return 1
        own = os.environ.get("VICOA_AGENT_INSTANCE_ID")
        if own and any(str(s.get("id")) == own for s in sessions):
            sessions = [s for s in sessions if str(s.get("id")) != own]
            print("This session is filed under it too, and stays open.")
        if not _archive_sessions(args, api_key, sessions):
            print(
                "error: not every session could be archived, so the worktree was "
                "left in place. Run this again to retry.",
                file=sys.stderr,
            )
            return 1

    if record is None or path is None:
        if sessions:
            print(f"Worktree {ref} was already gone.")
            return 0
        if _branch_exists(Path(main_path), ref):
            # Removed already and nothing left open: done, not a typo.
            done = "" if args.keep_sessions else ", and none of its sessions is open"
            print(f"Nothing to do: worktree {ref} is already gone{done}.")
            return 0
        names = sorted(_checkout_label(w) for w in listing["worktrees"])
        listed = ", ".join(names) if names else "none"
        tail = "" if args.keep_sessions else ", and no open session is filed under it"
        print(
            f"error: {main_display} has no worktree named '{ref}'{tail}. "
            f"Its worktrees: {listed}.",
            file=sys.stderr,
        )
        return 1

    if on_disk:
        _run_teardown(path, main_path)

    removed = remove_worktree(main_path, path, force=bool(args.force))
    if "error" in removed:
        print(f"error: couldn't remove {label}: {removed['error']}", file=sys.stderr)
        if sessions:
            print(
                "Its sessions are archived already. Fix that, then run this again.",
                file=sys.stderr,
            )
        return 1
    clear_setup_record(path)
    # A managed worktree is renamed into `.trash/` and deleted on a background
    # thread; finish that here, or exiting would leave it for the daemon's sweep.
    wait_for_reclaims()
    kept = f" The branch {record['branch']} is kept." if record.get("branch") else ""
    print(f"Removed worktree {label} ({display}).{kept}")
    return 0


_HANDLERS = {"setup": _cmd_setup, "new": _cmd_new, "remove": _cmd_remove}


def run_worktree_command(args) -> int:
    """Entry point wired into ``cli.py``'s dispatch for ``vicoa worktree``."""
    sub = getattr(args, "worktree_command", None)
    handler = _HANDLERS.get(sub) if sub else None
    if handler is None:
        print(
            "usage: vicoa worktree new [NAME] [--path DIR] [--no-setup]\n"
            "       vicoa worktree remove NAME|DIR [--force] [--keep-sessions]\n"
            "       vicoa worktree setup [PATH] [--trust] [--dry-run] [--force]\n"
            "Run `vicoa worktree --help` for details.",
            file=sys.stderr,
        )
        return 2
    return handler(args)


def add_worktree_subparser(subparsers) -> None:
    """Register the ``worktree`` subcommand tree on ``cli.py``'s subparsers."""
    parser = subparsers.add_parser(
        "worktree",
        help=(
            "Make a worktree for this session, remove one with its sessions, or "
            "run a worktree's setup commands"
        ),
    )
    sub = parser.add_subparsers(dest="worktree_command")

    new = sub.add_parser(
        "new",
        help="Make a worktree of this repository and move this session into it",
        description=(
            "Makes a git worktree (a separate checkout on a new branch) of the "
            "repository the current directory is in, where Vicoa makes one for a "
            "new session, and runs the repository's worktree.setup in it when "
            "the repository is trusted on this machine. Run inside a Vicoa "
            "session, it also files that session under the worktree, so the "
            "app shows it there and the session resumes there. Prints the "
            "folder to work in last. Inside a worktree already, it makes nothing "
            "and prints that folder. Exits 0 once the worktree exists, even when "
            "its setup fails (it says so)."
        ),
    )
    new.add_argument(
        "name",
        nargs="?",
        help=(
            "Name for the branch and folder, e.g. vic-42 (default: a random "
            "one). Taken already? The first free vic-42-2, vic-42-3, … is used"
        ),
    )
    new.add_argument(
        "--path",
        help="A directory inside the repository (default: current directory)",
    )
    new.add_argument(
        "--no-setup",
        action="store_true",
        help="Don't run the repository's worktree.setup commands",
    )
    new.add_argument(
        "--no-session",
        action="store_true",
        help="Don't file the current Vicoa session under the new worktree",
    )
    new.add_argument(
        "--api-key",
        help="API key (defaults to VICOA_API_KEY or the stored credential)",
    )
    new.add_argument(
        "--base-url",
        default=DEFAULT_API_URL,
        help="Base URL of the Vicoa API server",
    )

    remove = sub.add_parser(
        "remove",
        help="Archive a worktree's sessions and remove its folder (keeps the branch)",
        description=(
            "Does what Delete worktree does in the app: archives the open "
            "sessions filed under the worktree on this machine, runs its "
            "worktree.teardown when the repository is trusted here, and removes "
            "the worktree's folder. The branch is kept, so its commits stay. "
            "Refuses a worktree with uncommitted or untracked changes unless "
            "--force, and the one you are inside. A worktree that is already "
            "gone (removed with git) still has its sessions archived. The "
            "session running this command is never archived."
        ),
    )
    remove.add_argument(
        "worktree",
        help=(
            "The worktree's name, as the app shows it (its branch), or a folder "
            "inside it"
        ),
    )
    remove.add_argument(
        "--path",
        help=(
            "A directory inside the repository to look the name up in "
            "(default: current directory)"
        ),
    )
    remove.add_argument(
        "--force",
        action="store_true",
        help="Remove it even with uncommitted or untracked changes, deleting them",
    )
    remove.add_argument(
        "--keep-sessions",
        action="store_true",
        help="Leave the worktree's sessions open (needs no sign-in)",
    )
    remove.add_argument(
        "--api-key",
        help="API key (defaults to VICOA_API_KEY or the stored credential)",
    )
    remove.add_argument(
        "--base-url",
        default=DEFAULT_API_URL,
        help="Base URL of the Vicoa API server",
    )

    setup = sub.add_parser(
        "setup",
        help="Run the repository's worktree.setup commands in a checkout, now",
        description=(
            "Runs the source repository's worktree.setup commands (from its "
            ".vicoa/config.json or vicoa.json) inside the checkout at PATH — a "
            "linked worktree or the main checkout — echoing each command and "
            "streaming its output. Stops at the first failure. Writes the same "
            "run record the daemon does, so the dashboard shows this run too."
        ),
    )
    setup.add_argument(
        "path",
        nargs="?",
        help="A directory inside the worktree to set up (default: current directory)",
    )
    setup.add_argument(
        "--trust",
        action="store_true",
        help=(
            "Also trust the source repository's setup and teardown commands, as "
            "they are now, on this machine, so the daemon runs them automatically "
            "for new worktrees until they change"
        ),
    )
    setup.add_argument(
        "--dry-run",
        action="store_true",
        help="List the commands that would run, without running them",
    )
    setup.add_argument(
        "--force",
        action="store_true",
        help="Run even if a setup run for this worktree is already in progress",
    )
