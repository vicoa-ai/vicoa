"""Sessions agents keep on this machine (``vicoa.local_sessions``, issue #235).

The Claude source is exercised against transcripts written to a throwaway
``CLAUDE_CONFIG_DIR``; the Codex source against canned app-server answers, so
no ``codex`` binary is needed. The daemon RPCs and the CLI's ``--resume``
bridge are covered with fake server clients.
"""

from __future__ import annotations

import json
import sqlite3
import subprocess
import sys
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest

from vicoa import local_sessions
from vicoa.local_sessions import claude, codex, projects
from vicoa.local_sessions.types import (
    iso,
    HistoryMessage,
    LocalSession,
    LocalSessionError,
    Transcript,
)
from vicoa.machine_daemon import MachineDaemon
from vicoa.sdk.exceptions import APIError


# ---------------------------------------------------------------------------
# Claude
# ---------------------------------------------------------------------------


def _entry(
    kind: str, content: Any, *, at: str, cwd: str, entrypoint: str = "cli", **extra: Any
) -> dict:
    return {
        "type": kind,
        "entrypoint": entrypoint,
        "cwd": cwd,
        "gitBranch": "main",
        "uuid": str(uuid4()),
        "timestamp": at,
        "message": {"role": kind, "content": content},
        **extra,
    }


def _write_transcript(
    config: Path, cwd: str, entries: list[dict], session_id: str | None = None
) -> str:
    session_id = session_id or str(uuid4())
    project = config / "projects" / cwd.replace("/", "-")
    project.mkdir(parents=True, exist_ok=True)
    with (project / f"{session_id}.jsonl").open("w") as handle:
        for entry in entries:
            handle.write(json.dumps(entry) + "\n")
    return session_id


@pytest.fixture
def claude_home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    config = tmp_path / "claude-config"
    config.mkdir()
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(config))
    return config


@pytest.fixture
def repo(tmp_path: Path) -> str:
    path = tmp_path / "repo"
    path.mkdir()
    return str(path)


def _conversation(cwd: str, entrypoint: str = "cli") -> list[dict]:
    at = "2026-11-14T09:0{}:00.000Z"
    return [
        {"type": "session-owner", "owner": "someone"},
        # Newer transcripts open with bookkeeping that can run past 100 KB.
        {"type": "queue-operation", "content": "x" * 80_000},
        _entry(
            "user",
            "Cap the retries <system-reminder>noise</system-reminder>",
            at=at.format(0),
            cwd=cwd,
            entrypoint=entrypoint,
        ),
        _entry(
            "assistant",
            [
                {"type": "thinking", "thinking": "Look at the loop first."},
                {"type": "text", "text": "Capping at 5."},
                {
                    "type": "tool_use",
                    "id": "t1",
                    "name": "Read",
                    "input": {"file_path": "upload/retry.ts"},
                },
            ],
            at=at.format(1),
            cwd=cwd,
            entrypoint=entrypoint,
        ),
        _entry(
            "user",
            [{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}],
            at=at.format(2),
            cwd=cwd,
            entrypoint=entrypoint,
        ),
        _entry(
            "user",
            "injected",
            at=at.format(3),
            cwd=cwd,
            entrypoint=entrypoint,
            isMeta=True,
        ),
        _entry(
            "assistant",
            [{"type": "text", "text": "side chain"}],
            at=at.format(4),
            cwd=cwd,
            entrypoint=entrypoint,
            isSidechain=True,
        ),
        _entry(
            "user",
            "<command-name>/model</command-name>",
            at=at.format(5),
            cwd=cwd,
            entrypoint=entrypoint,
        ),
        _entry(
            "user",
            "<local-command-stdout>Set model to Opus</local-command-stdout>",
            at=at.format(6),
            cwd=cwd,
            entrypoint=entrypoint,
        ),
        _entry(
            "user",
            "summary of earlier turns",
            at=at.format(7),
            cwd=cwd,
            entrypoint=entrypoint,
            isCompactSummary=True,
        ),
        _entry(
            "user",
            "Also log the failure",
            at=at.format(8),
            cwd=cwd,
            entrypoint=entrypoint,
        ),
    ]


class TestClaudeSource:
    def test_reads_the_head_past_a_long_first_line(self, claude_home, repo):
        session_id = _write_transcript(
            claude_home, repo, _conversation(repo, "claude-desktop")
        )
        path = claude.find_transcript(session_id)
        assert path is not None
        head = claude._read_head(path)
        assert head.entrypoint == "claude-desktop"
        assert head.cwd == repo
        assert head.git_branch == "main"
        assert head.first_prompt == "Cap the retries"

    def test_lists_interactive_sessions_and_hides_scripted_ones(
        self, claude_home, repo
    ):
        mine = _write_transcript(claude_home, repo, _conversation(repo, "cli"))
        _write_transcript(claude_home, repo, _conversation(repo, "sdk-py"))

        listed = claude.list_sessions()
        assert [s.native_id for s in listed] == [mine]
        session = listed[0]
        assert session.source == "cli"
        assert session.source_label == "Terminal"
        assert session.cwd == repo
        assert session.title  # the SDK's summary or, failing that, the first prompt
        assert not session.scripted

        everything = claude.list_sessions(include_scripted=True)
        assert len(everything) == 2
        assert any(s.scripted and s.source == "sdk-py" for s in everything)

    def test_a_chat_from_an_unnamed_app_is_a_plain_session(self, claude_home, repo):
        _write_transcript(claude_home, repo, _conversation(repo, "sdk-ts"))
        _write_transcript(claude_home, repo, _conversation(repo, "sdk-cli"))
        (listed,) = claude.list_sessions()
        assert listed.source == "sdk-ts"
        assert not listed.scripted
        assert listed.app is None
        assert listed.source_label is None

    def test_directory_filter(self, claude_home, repo, tmp_path):
        other = tmp_path / "elsewhere"
        other.mkdir()
        inside = _write_transcript(claude_home, repo, _conversation(repo))
        _write_transcript(claude_home, str(other), _conversation(str(other)))
        assert [s.native_id for s in claude.list_sessions(directory=repo)] == [inside]

    def test_transcript_follows_the_terminal_wrapper_rules(self, claude_home, repo):
        session_id = _write_transcript(claude_home, repo, _conversation(repo))
        transcript = claude.read_transcript(session_id)
        rows = [(m.sender, m.content, bool(m.metadata)) for m in transcript.messages]
        assert rows[0] == ("user", "Cap the retries", False)
        assert rows[1] == ("agent", "Look at the loop first.", True)  # thinking card
        assert rows[2][0] == "agent" and rows[2][1].startswith("Capping at 5.")
        assert "Read" in rows[2][1]
        # tool result, meta, side chain, command echo and compact summary are gone;
        # the slash command's output stays, on the agent's side.
        assert (
            "agent",
            "<local-command-stdout>Set model to Opus</local-command-stdout>",
            False,
        ) in rows
        assert rows[-1] == ("user", "Also log the failure", False)
        assert len(rows) == 5
        times = [m.created_at for m in transcript.messages]
        assert times == sorted(times)

    def test_an_app_that_ran_it_is_named(self, claude_home, repo):
        _write_transcript(claude_home, repo, _conversation(repo, "t3-code"))
        _write_transcript(claude_home, repo, _conversation(repo, "cli"))
        by_source = {s.source: s for s in claude.list_sessions()}
        assert by_source["t3-code"].app == "T3 Code"
        assert by_source["t3-code"].source_label == "T3 Code"
        assert by_source["cli"].app is None

    def test_config_is_what_the_session_last_ran_with(self, claude_home, repo):
        def reply(model: str, minute: int, **extra: Any) -> dict:
            entry = _entry(
                "assistant",
                [{"type": "text", "text": "ok"}],
                at=f"2026-11-14T10:0{minute}:00.000Z",
                cwd=repo,
                **extra,
            )
            entry["message"]["model"] = model
            return entry

        session_id = _write_transcript(
            claude_home,
            repo,
            [
                *_conversation(repo),
                reply("claude-opus-5", 0, effort="max"),
                {"type": "permission-mode", "permissionMode": "plan"},
                reply("claude-sonnet-5-5", 1, effort="low"),
                {"type": "permission-mode", "permissionMode": "bypassPermissions"},
                reply("claude-haiku-4-5", 2, effort="high", isSidechain=True),
                reply("<synthetic>", 3),
            ],
        )
        assert claude.read_transcript(session_id).config == {
            "model": "claude-sonnet-5-5",
            "thinking_effort": "low",
            "permission_mode": "bypassPermissions",
        }

    def test_config_leaves_out_what_was_not_recorded(self, claude_home, repo):
        session_id = _write_transcript(claude_home, repo, _conversation(repo))
        assert claude.read_transcript(session_id).config == {}

    def test_unknown_session(self, claude_home):
        with pytest.raises(local_sessions.LocalSessionNotFound):
            claude.read_transcript(str(uuid4()))


# ---------------------------------------------------------------------------
# Codex
# ---------------------------------------------------------------------------


class TestCodexConversion:
    def test_items_become_rows_in_order(self):
        turns = [
            {
                "startedAt": 1_794_668_660,
                "completedAt": 1_794_668_670,
                "status": "completed",
                "items": [
                    {
                        "type": "userMessage",
                        "content": [
                            {"type": "text", "text": "Why is the deploy stale?"}
                        ],
                    },
                    {
                        "type": "reasoning",
                        "summary": ["Check the image tag."],
                        "content": [],
                    },
                    {"type": "agentMessage", "text": "The tag is pinned."},
                ],
            },
            {
                "startedAt": 1_794_668_700_000,  # milliseconds on this field
                "completedAt": None,
                "status": "failed",
                "error": {"message": "stream disconnected"},
                "items": [
                    {
                        "type": "userMessage",
                        "content": [{"type": "localImage", "path": "/tmp/a.png"}],
                    }
                ],
            },
        ]
        rows = codex.convert_turns(turns, fallback_at=None)
        assert [(r.sender, r.content) for r in rows] == [
            ("user", "Why is the deploy stale?"),
            ("agent", "Reasoning:\nCheck the image tag."),
            ("agent", "The tag is pinned."),
            ("user", "[Image]"),
            ("agent", "This turn failed: stream disconnected"),
        ]
        assert rows[1].metadata == {"thinking": {"source": "codex"}}
        assert rows[0].created_at == 1_794_668_660
        assert rows[2].created_at == 1_794_668_670
        assert rows[3].created_at == 1_794_668_700
        assert [r.created_at for r in rows] == sorted(r.created_at for r in rows)

    def test_session_reads_the_originator_from_the_rollout(self, tmp_path):
        rollout = tmp_path / "rollout.jsonl"
        rollout.write_text(
            json.dumps(
                {"type": "session_meta", "payload": {"originator": "Codex Desktop"}}
            )
            + "\n"
        )
        session = codex._session_from(
            {
                "id": "t1",
                "path": str(rollout),
                "cwd": "/repo",
                "preview": "Fix it\nmore",
                "updatedAt": 1_794_668_700,
                "source": "vscode",
            }
        )
        assert session.source == "Codex Desktop"
        assert session.source_label == "Codex desktop"
        assert session.title == "Fix it"
        assert not session.scripted

    @pytest.mark.parametrize(
        ("originator", "app"),
        [("T3 Code", "T3 Code"), ("orca_desktop", "Orca"), ("codex-tui", None)],
    )
    def test_an_app_that_ran_it_is_named(self, originator, app):
        session = codex._session_from({"id": "t1", "originator": originator})
        assert session.app == app
        assert session.source_label == (app or "Terminal")

    def test_session_takes_the_originator_codex_reports(self, tmp_path):
        # Codex compresses old rollouts to `.jsonl.zst` and keeps reporting the
        # `.jsonl` path, so the file is no longer there to read.
        session = codex._session_from(
            {
                "id": "t1",
                "path": str(tmp_path / "gone.jsonl"),
                "cwd": "/repo",
                "originator": "T3 Code",
                "gitInfo": {"originUrl": "git@github.com:acme/repo.git"},
            }
        )
        assert session.source == "T3 Code"
        assert session.app == "T3 Code"
        assert session.git_remote_url == "git@github.com:acme/repo.git"

    def test_a_chat_with_no_project_is_told_apart(self, monkeypatch, tmp_path):
        monkeypatch.setenv("HOME", str(tmp_path))
        chats = tmp_path / "Documents" / "Codex"
        assert codex.is_projectless(str(chats / "2026-12-01" / "new-chat"))
        assert not codex.is_projectless(str(chats / "my-app"))
        assert not codex.is_projectless(str(tmp_path / "repo"))
        assert not codex.is_projectless("/elsewhere/Documents/Codex/2026-12-01")

    @pytest.mark.parametrize(
        ("approval", "sandbox", "mode"),
        [
            ("never", {"type": "danger-full-access"}, "bypassPermissions"),
            ("never", {"type": "disabled"}, "bypassPermissions"),
            ("never", {"type": "read-only"}, "default"),
            ("on-request", {"type": "danger-full-access"}, "default"),
        ],
    )
    def test_full_access_comes_from_codexs_database(
        self, monkeypatch, tmp_path, approval, sandbox, mode
    ):
        monkeypatch.setenv("CODEX_HOME", str(tmp_path))
        # An older schema version is left behind by an upgrade.
        (tmp_path / "state_4.sqlite").touch()
        with sqlite3.connect(tmp_path / "state_5.sqlite") as db:
            db.execute("CREATE TABLE threads (id, approval_mode, sandbox_policy)")
            db.execute(
                "INSERT INTO threads VALUES (?, ?, ?)",
                ("t1", approval, json.dumps(sandbox)),
            )
        db.close()
        thread = {"id": "t1", "model": "gpt-6-luna", "reasoningEffort": "xhigh"}
        assert codex.recorded_config(thread) == {
            "model": "gpt-6-luna",
            "reasoning_effort": "xhigh",
            "permission_mode": mode,
        }
        assert codex.recorded_permission_mode("unknown") is None

    def test_permission_mode_without_a_database(self, monkeypatch, tmp_path):
        monkeypatch.setenv("CODEX_HOME", str(tmp_path))
        assert codex.recorded_config({"id": "t1"}) == {}

    def test_classification(self):
        assert codex.is_scripted("codex_exec", None)
        assert codex.is_scripted(None, "exec")
        assert codex.is_scripted("Codex Desktop", "vscode", "automation")
        assert not codex.is_scripted("Codex Desktop", "vscode", "user")
        assert codex.is_vicoa("vicoa")
        assert codex.is_vicoa("vicoa-frame-probe")
        assert not codex.is_vicoa("codex_cli_rs")


class _FakeTransport:
    def __init__(self, pages: list[dict]):
        self.pages = pages
        self.calls: list[tuple[str, dict]] = []

    async def send_request(
        self, method: str, params: dict, *, timeout: float | None = None
    ) -> dict:
        self.calls.append((method, params))
        return self.pages.pop(0)


def _thread(
    thread_id: str, cwd: str, rollout: Path, originator: str, **extra: Any
) -> dict:
    rollout.write_text(
        json.dumps({"type": "session_meta", "payload": {"originator": originator}})
        + "\n"
    )
    return {
        "id": thread_id,
        "cwd": cwd,
        "path": str(rollout),
        "preview": thread_id,
        "updatedAt": 1_794_668_700,
        **extra,
    }


def test_codex_list_filters_and_pages(tmp_path, monkeypatch):
    pages = [
        {
            "data": [
                _thread("cli", "/repo", tmp_path / "a.jsonl", "codex_cli_rs"),
                _thread("ours", "/repo", tmp_path / "b.jsonl", "vicoa"),
                _thread("script", "/repo", tmp_path / "c.jsonl", "codex_exec"),
                _thread(
                    "ephemeral",
                    "/repo",
                    tmp_path / "d.jsonl",
                    "codex_cli_rs",
                    ephemeral=True,
                ),
            ],
            "nextCursor": "page-2",
        },
        {
            "data": [
                _thread("desktop", "/other", tmp_path / "e.jsonl", "Codex Desktop")
            ],
            "nextCursor": None,
        },
    ]
    transport = _FakeTransport(pages)

    async def fake_app_server(work):
        return await work(transport)

    monkeypatch.setattr(codex, "_with_app_server", fake_app_server)
    listed = codex.list_sessions(limit=10)
    assert [s.native_id for s in listed] == ["cli", "desktop"]
    assert transport.calls[1] == ("thread/list", {"limit": 100, "cursor": "page-2"})


# ---------------------------------------------------------------------------
# Merging, linking and the import payload
# ---------------------------------------------------------------------------


def _session(
    agent: str,
    native_id: str,
    updated: float,
    cwd: str | None = "/repo",
    **extra: Any,
) -> LocalSession:
    return LocalSession(
        agent=agent,
        native_id=native_id,
        title=native_id,
        cwd=cwd,
        updated_at=updated,
        **extra,
    )


class _FakeSource:
    LABEL = "Fake agent"

    def __init__(
        self,
        sessions: list[LocalSession] | None = None,
        error: str | None = None,
        transcript: Transcript | None = None,
    ):
        self.sessions = sessions or []
        self.error = error
        self.transcript = transcript

    def list_sessions(self, *, directory=None, limit=50, include_scripted=False):
        if self.error:
            raise LocalSessionError(self.error)
        return self.sessions[:limit]

    def read_transcript(self, native_id):
        assert self.transcript is not None
        return self.transcript

    def has_session(self, native_id):
        known = {s.native_id for s in self.sessions}
        if self.transcript is not None:
            known.add(self.transcript.session.native_id)
        return native_id in known


class _MustNotBeAsked(_FakeSource):
    def has_session(self, native_id):
        raise AssertionError("asked after an earlier agent already claimed the id")


class _FakeClient:
    def __init__(
        self,
        matches: dict[str, str] | None = None,
        projects: dict[str, dict[str, str]] | None = None,
    ):
        self.matches = matches or {}
        self.projects = projects or {}
        self.imported: list[dict] = []

    def folder_projects(self, *, machine_id, home_dir, folders):
        return [self.projects.get(folder["project"]) for folder in folders]

    def lookup_native_sessions(self, *, machine_id, agent, native_session_ids):
        return {i: self.matches[i] for i in native_session_ids if i in self.matches}

    def import_session(self, payload, timeout=None):
        self.imported.append(payload)
        return {
            "agent_instance_id": "vicoa-1",
            "created": True,
            "message_count": len(payload["messages"]),
        }

    def close(self):
        pass


@pytest.fixture(autouse=True)
def no_real_sessions(monkeypatch: pytest.MonkeyPatch) -> None:
    """Without this, listing every agent reads the machine the tests run on."""
    for agent in ("opencode", "antigravity"):
        monkeypatch.setitem(local_sessions.SOURCES, agent, _FakeSource())


def test_list_merges_sources_newest_first_and_reports_failures(monkeypatch):
    monkeypatch.setitem(
        local_sessions.SOURCES,
        "claude",
        _FakeSource([_session("claude", "c1", 30), _session("claude", "c2", 10)]),
    )
    monkeypatch.setitem(
        local_sessions.SOURCES,
        "codex",
        _FakeSource(error="Codex isn't installed on this machine"),
    )
    result = local_sessions.list_local_sessions(limit=1)
    assert [s["native_id"] for s in result["sessions"]] == ["c1"]
    assert result["has_more"] is True
    assert result["errors"] == {"codex": "Codex isn't installed on this machine"}
    second = local_sessions.list_local_sessions(limit=1, offset=1)
    assert [s["native_id"] for s in second["sessions"]] == ["c2"]
    assert second["has_more"] is False


def test_mark_linked_sets_the_vicoa_session():
    sessions = [
        _session("claude", "c1", 1).to_wire(),
        _session("claude", "c2", 1).to_wire(),
    ]
    local_sessions.mark_linked(_FakeClient({"c1": "vicoa-c1"}), "machine-1", sessions)
    assert [s["vicoa_instance_id"] for s in sessions] == ["vicoa-c1", None]


def test_payload_trims_long_sessions_and_says_so(monkeypatch, tmp_path):
    monkeypatch.setattr(local_sessions, "MAX_IMPORTED_MESSAGES", 3)
    messages = [
        HistoryMessage("user" if i % 2 == 0 else "agent", f"m{i}", 1000.0 + i)
        for i in range(5)
    ]
    transcript = Transcript(
        session=_session("claude", "c1", 1, cwd=str(tmp_path)), messages=messages
    )
    payload = local_sessions.build_import_payload(transcript, machine_id="machine-1")
    contents = [m["content"] for m in payload["messages"]]
    assert contents == [
        "3 earlier messages from this session weren't imported.",
        "m3",
        "m4",
    ]
    assert payload["machine_id"] == "machine-1"
    assert payload["project"] == str(tmp_path)
    assert payload["started_at"].startswith("1970-01-01T00:16:40")


def test_payload_stores_the_folder_like_registration(monkeypatch, tmp_path):
    # Registration stores `~/…` (get_project_path) and the sidebar groups a
    # project's sessions by that string: an absolute path for the same folder
    # showed the worktree twice.
    monkeypatch.setenv("HOME", str(tmp_path))
    folder = tmp_path / "work" / "repo"
    folder.mkdir(parents=True)
    transcript = Transcript(
        session=_session("claude", "c1", 1, cwd=str(folder)), messages=[]
    )
    payload = local_sessions.build_import_payload(transcript, machine_id="m")
    assert payload["project"] == "~/work/repo"
    assert payload["home_dir"] == str(tmp_path)


def test_payload_carries_the_git_identity(tmp_path):
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    transcript = Transcript(
        session=_session("codex", "t1", 1, cwd=str(tmp_path)), messages=[]
    )
    payload = local_sessions.build_import_payload(transcript, machine_id="m")
    assert Path(payload["repo_root"]).resolve() == tmp_path.resolve()


def test_payload_carries_what_the_session_ran_with(tmp_path):
    transcript = Transcript(
        session=_session("claude", "c1", 1, cwd=str(tmp_path)),
        messages=[],
        config={"model": "claude-opus-5"},
    )
    payload = local_sessions.build_import_payload(transcript, machine_id="m")
    assert payload["session_config"] == {"model": "claude-opus-5"}


def test_payload_names_the_folder_a_new_project_links_to(tmp_path):
    folder = tmp_path / "notes" / "ideas"
    folder.mkdir(parents=True)
    transcript = Transcript(
        session=_session("claude", "c1", 1, cwd=str(folder)), messages=[]
    )
    payload = local_sessions.build_import_payload(
        transcript, machine_id="m", project_dir=str(tmp_path / "notes")
    )
    assert payload["project_root"] == str(tmp_path / "notes")
    assert "project_root" not in local_sessions.build_import_payload(
        transcript, machine_id="m"
    )


def test_payload_never_links_a_project_to_a_worktree(tmp_path):
    main, worktree = _repo_with_worktree(tmp_path)
    transcript = Transcript(
        session=_session("claude", "c1", 1, cwd=str(worktree)), messages=[]
    )
    to_worktree = local_sessions.build_import_payload(
        transcript, machine_id="m", project_dir=str(worktree)
    )
    assert "project_root" not in to_worktree
    to_main = local_sessions.build_import_payload(
        transcript, machine_id="m", project_dir=str(main)
    )
    assert to_main["project_root"] == str(main)


def test_payload_of_a_gone_folder(tmp_path):
    session = _session(
        "codex",
        "t1",
        1,
        cwd=str(tmp_path / "gone"),
        git_remote_url="git@github.com:acme/repo.git",
    )
    payload = local_sessions.build_import_payload(
        Transcript(session=session, messages=[]),
        machine_id="m",
        project_dir=str(tmp_path / "gone"),
    )
    assert payload["folder_missing"] is True
    assert payload["git_remote_url"] == "git@github.com:acme/repo.git"
    assert "project_root" not in payload


# ---------------------------------------------------------------------------
# Sessions by project
# ---------------------------------------------------------------------------


def _git(folder: Path, *args: str) -> None:
    subprocess.run(
        [
            "git",
            "-C",
            str(folder),
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.com",
            *args,
        ],
        check=True,
        capture_output=True,
    )


def _clone(folder: Path, remote: str | None = None) -> Path:
    folder.mkdir(parents=True)
    _git(folder, "init", "-q")
    if remote:
        _git(folder, "remote", "add", "origin", remote)
    return folder


def _repo_with_worktree(tmp_path: Path) -> tuple[Path, Path]:
    main = _clone(tmp_path.resolve() / "main")
    _git(main, "commit", "-q", "--allow-empty", "-m", "x")
    worktree = tmp_path.resolve() / "wt"
    _git(main, "worktree", "add", "-q", str(worktree), "-b", "feature")
    return main, worktree


def _pending(client: _FakeClient, *sessions: LocalSession) -> list[dict[str, Any]]:
    groups = projects.pending_projects(client, "machine-1", list(sessions))
    return [group.to_wire(20) for group in groups]


def _summary(rows: list[dict[str, Any]]) -> list[tuple[str, str, list[str]]]:
    return [
        (row["name"], row["project_dir"], [s["native_id"] for s in row["sessions"]])
        for row in rows
    ]


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    path = tmp_path.resolve() / "home"
    path.mkdir()
    monkeypatch.setenv("HOME", str(path))
    return path


class TestSessionsByProject:
    def test_clones_of_a_repo_are_one_project_linked_to_the_last_used(self, home):
        old = _clone(home / "old", "https://github.com/Acme/App.git")
        new = _clone(home / "new", "git@github.com:acme/app.git")
        (new / "docs").mkdir()
        rows = _pending(
            _FakeClient(),
            _session("claude", "a", 1, cwd=str(old)),
            _session("codex", "b", 3, cwd=str(new / "docs"), app="T3 Code"),
            _session("claude", "c", 2, cwd=str(new)),
        )
        assert _summary(rows) == [("new", "~/new", ["b", "c", "a"])]
        assert rows[0]["project_id"] is None
        assert rows[0]["agents"] == [
            {
                "agent": "codex",
                "apps": ["T3 Code"],
                "updated_at": iso(3),
                "session_count": 1,
            },
            {
                "agent": "claude",
                "apps": [],
                "updated_at": iso(2),
                "session_count": 2,
            },
        ]

    def test_a_worktree_is_filed_with_its_main_checkout(self, home):
        main, worktree = _repo_with_worktree(home)
        rows = _pending(_FakeClient(), _session("claude", "a", 1, cwd=str(worktree)))
        assert _summary(rows) == [("main", "~/main", ["a"])]

    def test_plain_folders_join_the_topmost_and_repos_inside_do_not(self, home):
        notes = home / "notes"
        (notes / "ideas" / "deep").mkdir(parents=True)
        repo = _clone(notes / "repo")
        (home / "notes-2").mkdir()
        rows = _pending(
            _FakeClient(),
            _session("claude", "deep", 9, cwd=str(notes / "ideas" / "deep")),
            _session("claude", "repo", 8, cwd=str(repo)),
            _session("claude", "sibling", 7, cwd=str(home / "notes-2")),
            _session("claude", "top", 6, cwd=str(notes)),
        )
        assert _summary(rows) == [
            ("notes", "~/notes", ["deep", "top"]),
            ("repo", "~/notes/repo", ["repo"]),
            ("notes-2", "~/notes-2", ["sibling"]),
        ]

    def test_a_folder_of_an_existing_project_joins_it(self, home):
        for name in ("a", "b", "b/sub"):
            (home / name).mkdir()
        mine = {"id": "p1", "name": "My project"}
        rows = _pending(
            _FakeClient(projects={"~/a": mine, "~/b/sub": mine}),
            _session("claude", "s1", 3, cwd=str(home / "a")),
            _session("claude", "s2", 2, cwd=str(home / "b" / "sub")),
            _session("claude", "s3", 1, cwd=str(home / "b")),
        )
        assert _summary(rows) == [
            ("My project", "~/a", ["s1", "s2"]),
            ("b", "~/b", ["s3"]),
        ]
        assert [row["project_id"] for row in rows] == ["p1", None]

    def test_leaves_out_what_has_no_project_or_is_in_vicoa(self, home):
        (home / "app").mkdir()
        (home / ".t3" / "scratch").mkdir(parents=True)
        rows = _pending(
            _FakeClient(matches={"known": "vicoa-1"}),
            _session("claude", "known", 9, cwd=str(home / "app")),
            _session("codex", "chat", 8, cwd=str(home / "app"), projectless=True),
            _session("claude", "gone", 7, cwd=str(home / "deleted")),
            _session("claude", "home", 6, cwd=str(home)),
            _session("claude", "root", 5, cwd="/"),
            _session("claude", "scratch", 4, cwd=str(home / ".t3" / "scratch")),
        )
        assert rows == []

    def test_a_repository_in_a_hidden_folder_is_a_project(self, home):
        dotfiles = _clone(home / ".dotfiles")
        rows = _pending(_FakeClient(), _session("claude", "a", 1, cwd=str(dotfiles)))
        assert _summary(rows) == [(".dotfiles", "~/.dotfiles", ["a"])]

    def test_a_row_names_the_newest_sessions_of_each_agent(self, home):
        (home / "app").mkdir()
        cwd = str(home / "app")
        sessions = [_session("claude", f"s{i}", i, cwd=cwd) for i in range(2, 7)]
        sessions.append(_session("codex", "old", 1, cwd=cwd))
        groups = projects.pending_projects(_FakeClient(), "m", sessions)
        row = groups[0].to_wire(2)
        assert [agent["session_count"] for agent in row["agents"]] == [5, 1]
        assert row["sessions"] == [
            {"agent": "claude", "native_id": "s6"},
            {"agent": "claude", "native_id": "s5"},
            {"agent": "codex", "native_id": "old"},
        ]

    @pytest.mark.skipif(sys.platform != "darwin", reason="a macOS prompt")
    def test_folders_macos_guards_are_only_looked_at(self, home, monkeypatch):
        repo = _clone(home / "Documents" / "app")
        (repo / "src").mkdir()

        def no_git(path):
            raise AssertionError(f"ran git in {path}")

        monkeypatch.setattr(projects, "get_git_identity", no_git)
        rows = _pending(
            _FakeClient(), _session("claude", "a", 1, cwd=str(repo / "src"))
        )
        assert _summary(rows) == [("app", "~/Documents/app", ["a"])]


def test_payload_needs_a_folder():
    transcript = Transcript(session=_session("claude", "c1", 1, cwd=None), messages=[])
    with pytest.raises(LocalSessionError):
        local_sessions.build_import_payload(transcript, machine_id="m")


def test_import_posts_the_transcript(monkeypatch, tmp_path):
    transcript = Transcript(
        session=_session("claude", "c1", 1, cwd=str(tmp_path)),
        messages=[HistoryMessage("user", "hi", 1000.0)],
    )
    monkeypatch.setitem(
        local_sessions.SOURCES, "claude", _FakeSource(transcript=transcript)
    )
    client = _FakeClient()
    result = local_sessions.import_local_session(
        client, machine_id="m", agent="claude", native_id="c1"
    )
    assert result == {
        "agent": "claude",
        "agent_instance_id": "vicoa-1",
        "created": True,
        "message_count": 1,
        "title": "c1",
    }
    assert client.imported[0]["native_session_id"] == "c1"


def test_find_agent_asks_in_order_and_stops_at_the_first(monkeypatch, tmp_path):
    transcript = Transcript(
        session=_session("claude", "c1", 1, cwd=str(tmp_path)), messages=[]
    )
    monkeypatch.setitem(
        local_sessions.SOURCES, "claude", _FakeSource(transcript=transcript)
    )
    monkeypatch.setitem(local_sessions.SOURCES, "codex", _MustNotBeAsked())
    assert local_sessions.find_agent("c1") == "claude"


def test_find_agent_names_every_agent_it_looked_in(monkeypatch):
    monkeypatch.setitem(local_sessions.SOURCES, "claude", _FakeSource())
    monkeypatch.setitem(local_sessions.SOURCES, "codex", _FakeSource())
    with pytest.raises(local_sessions.LocalSessionNotFound) as caught:
        local_sessions.find_agent("nope")
    assert "looked in Fake agent, Fake agent" in str(caught.value)


def test_import_without_an_agent_finds_it(monkeypatch, tmp_path):
    transcript = Transcript(
        session=_session("codex", "t1", 1, cwd=str(tmp_path)), messages=[]
    )
    monkeypatch.setitem(local_sessions.SOURCES, "claude", _FakeSource())
    monkeypatch.setitem(
        local_sessions.SOURCES, "codex", _FakeSource(transcript=transcript)
    )
    result = local_sessions.import_local_session(
        _FakeClient(), machine_id="m", native_id="t1"
    )
    assert result["agent"] == "codex"


def test_agent_labels_come_from_the_sources():
    assert local_sessions.agent_label("claude") == "Claude Code"
    assert local_sessions.agent_label("codex") == "Codex"
    assert local_sessions.agent_label("unknown") == "unknown"


def test_unsupported_agent():
    with pytest.raises(LocalSessionError):
        local_sessions.import_local_session(
            _FakeClient(), machine_id="m", agent="cursor", native_id="x"
        )


# ---------------------------------------------------------------------------
# Daemon RPCs
# ---------------------------------------------------------------------------


@pytest.fixture
def daemon(monkeypatch) -> MachineDaemon:
    daemon = MachineDaemon(api_key="test-key", base_url="http://localhost:0")
    daemon.machine_id = "machine-1"
    monkeypatch.setattr(
        daemon, "_import_client", lambda: _FakeClient({"c1": "vicoa-c1"})
    )
    return daemon


def test_daemon_advertises_its_methods(daemon):
    methods = daemon._supported_rpc_methods()
    assert "list-local-sessions" in methods
    assert "list-local-projects" in methods
    assert "import-local-session" in methods
    assert "read-local-session" in methods
    assert {"session-import", "session-history"} <= set(daemon._capabilities())


def test_daemon_lists_and_marks(daemon, monkeypatch):
    monkeypatch.setitem(
        local_sessions.SOURCES,
        "claude",
        _FakeSource([_session("claude", "c1", 2), _session("claude", "c2", 1)]),
    )
    monkeypatch.setitem(local_sessions.SOURCES, "codex", _FakeSource())
    result = daemon._handle_rpc_request(
        {"method": "list-local-sessions", "params": {"limit": 10}}
    )
    assert [(s["native_id"], s["vicoa_instance_id"]) for s in result["sessions"]] == [
        ("c1", "vicoa-c1"),
        ("c2", None),
    ]


def test_daemon_lists_projects_and_one_projects_sessions(daemon, monkeypatch, home):
    (home / "app").mkdir()
    (home / "other").mkdir()
    mine = {"id": "p1", "name": "App"}
    monkeypatch.setattr(
        daemon, "_import_client", lambda: _FakeClient(projects={"~/app": mine})
    )
    monkeypatch.setitem(
        local_sessions.SOURCES,
        "claude",
        _FakeSource(
            [
                _session("claude", "c1", 3, cwd=str(home / "app")),
                _session("claude", "c2", 2, cwd=str(home / "app")),
                _session("claude", "c3", 1, cwd=str(home / "other")),
            ]
        ),
    )
    monkeypatch.setitem(
        local_sessions.SOURCES, "codex", _FakeSource(error="Codex isn't installed")
    )
    listed = daemon._handle_rpc_request(
        {"method": "list-local-projects", "params": {"limit": 1}}
    )
    assert _summary(listed["projects"]) == [
        ("App", "~/app", ["c1"]),
        ("other", "~/other", ["c3"]),
    ]
    assert listed["errors"] == {"codex": "Codex isn't installed"}

    sessions = daemon._handle_rpc_request(
        {"method": "list-local-sessions", "params": {"project_id": "p1"}}
    )["sessions"]
    assert [s["native_id"] for s in sessions] == ["c1", "c2"]
    assert sessions[0]["title"] == "c1"

    everywhere = daemon._handle_rpc_request(
        {"method": "list-local-sessions", "params": {"all_projects": True}}
    )["sessions"]
    assert [
        (s["native_id"], s["project_id"], s["project_name"], s["project_dir"])
        for s in everywhere
    ] == [
        ("c1", "p1", "App", "~/app"),
        ("c2", "p1", "App", "~/app"),
        ("c3", None, "other", "~/other"),
    ]


def test_daemon_reads_a_session_without_importing_it(daemon, monkeypatch):
    transcript = Transcript(
        session=_session("claude", "c1", 1),
        messages=[HistoryMessage("user", f"m{i}", float(i)) for i in range(250)],
        config={"model": "opus"},
    )
    monkeypatch.setitem(
        local_sessions.SOURCES, "claude", _FakeSource(transcript=transcript)
    )

    def read(**params: Any) -> dict[str, Any]:
        return daemon._handle_rpc_request(
            {
                "method": "read-local-session",
                "params": {"agent": "claude", "native_id": "c1", **params},
            }
        )

    newest = read()
    assert [m["index"] for m in newest["messages"]] == list(range(150, 250))
    assert newest["messages"][-1]["content"] == "m249"
    assert newest["has_more"] is True
    assert newest["config"] == {"model": "opus"}
    assert newest["session"]["title"] == "c1"
    assert newest["vicoa_instance_id"] == "vicoa-c1"

    oldest = read(before=50)
    assert [m["index"] for m in oldest["messages"]] == list(range(50))
    assert oldest["has_more"] is False
    assert read(before=0)["messages"] == []


def test_daemon_says_why_a_session_cannot_be_read(daemon):
    assert daemon._handle_rpc_request(
        {"method": "read-local-session", "params": {"agent": "claude"}}
    ) == {"error": "agent and native_id are required"}
    assert daemon._handle_rpc_request(
        {"method": "read-local-session", "params": {"agent": "x", "native_id": "1"}}
    ) == {"error": "Importing x sessions isn't supported yet"}


def test_daemon_says_why_the_projects_cannot_be_listed(daemon, monkeypatch, tmp_path):
    class Failing(_FakeClient):
        def folder_projects(self, *, machine_id, home_dir, folders):
            raise APIError(500, "it broke")

    monkeypatch.setattr(daemon, "_import_client", Failing)
    session = _session("claude", "c1", 1, cwd=str(tmp_path))
    monkeypatch.setitem(local_sessions.SOURCES, "claude", _FakeSource([session]))
    monkeypatch.setitem(local_sessions.SOURCES, "codex", _FakeSource())
    assert daemon._handle_rpc_request({"method": "list-local-projects"}) == {
        "error": "Couldn't list the projects: it broke"
    }


def test_daemon_import_validates_and_reports(daemon, monkeypatch, tmp_path):
    assert daemon._handle_rpc_request(
        {"method": "import-local-session", "params": {"agent": "claude"}}
    ) == {"error": "native_id is required"}
    transcript = Transcript(
        session=_session("claude", "c9", 1, cwd=str(tmp_path)), messages=[]
    )
    monkeypatch.setitem(
        local_sessions.SOURCES, "claude", _FakeSource(transcript=transcript)
    )
    result = daemon._handle_rpc_request(
        {
            "method": "import-local-session",
            "params": {"agent": "claude", "native_id": "c9"},
        }
    )
    assert result["agent_instance_id"] == "vicoa-1"
    assert result["created"] is True


def test_daemon_import_finds_the_agent_when_not_given(daemon, monkeypatch, tmp_path):
    transcript = Transcript(
        session=_session("codex", "t7", 1, cwd=str(tmp_path)), messages=[]
    )
    monkeypatch.setitem(local_sessions.SOURCES, "claude", _FakeSource())
    monkeypatch.setitem(
        local_sessions.SOURCES, "codex", _FakeSource(transcript=transcript)
    )
    result = daemon._handle_rpc_request(
        {"method": "import-local-session", "params": {"native_id": "t7"}}
    )
    assert result["agent"] == "codex"


def test_daemon_import_needs_a_registered_machine(daemon):
    daemon.machine_id = None
    result = daemon._handle_rpc_request(
        {
            "method": "import-local-session",
            "params": {"agent": "claude", "native_id": "c9"},
        }
    )
    assert result == {"error": "This machine isn't registered with Vicoa yet"}


# ---------------------------------------------------------------------------
# CLI: `vicoa --resume <native id>`
# ---------------------------------------------------------------------------


class _Args:
    base_url = "http://localhost:0"


def test_resume_resolves_an_already_linked_session(monkeypatch):
    from vicoa.commands import local_import

    monkeypatch.setattr(local_import, "_machine_id", lambda args: "machine-1")
    monkeypatch.setattr(
        local_import, "_client", lambda args, key: _FakeClient({"thread-1": "vicoa-9"})
    )
    assert local_import.resolve_resume_target(_Args(), "key", "thread-1", "codex") == (
        "codex",
        "vicoa-9",
    )


def test_resume_without_a_terminal_prints_the_import_command(
    monkeypatch, claude_home, repo, capsys
):
    from vicoa.commands import local_import

    session_id = _write_transcript(claude_home, repo, _conversation(repo))
    monkeypatch.setattr(local_import, "_machine_id", lambda args: "machine-1")
    monkeypatch.setattr(local_import, "_client", lambda args, key: _FakeClient())
    monkeypatch.setattr("sys.stdin.isatty", lambda: False)
    assert (
        local_import.resolve_resume_target(_Args(), "key", session_id, "claude") is None
    )
    assert f"vicoa session import {session_id}" in capsys.readouterr().err


def test_resume_of_an_unknown_id(monkeypatch, claude_home, capsys):
    from vicoa.commands import local_import

    monkeypatch.setitem(local_sessions.SOURCES, "codex", _FakeSource())
    monkeypatch.setattr(local_import, "_machine_id", lambda args: "machine-1")
    monkeypatch.setattr(local_import, "_client", lambda args, key: _FakeClient())
    assert (
        local_import.resolve_resume_target(_Args(), "key", str(uuid4()), "claude")
        is None
    )
    err = capsys.readouterr().err
    # `vicoa --resume` runs Claude, so only Claude's sessions are looked in.
    assert "No session" in err and "(looked in Claude Code)" in err


# ---------------------------------------------------------------------------
# CLI: `vicoa session import`
# ---------------------------------------------------------------------------


class _ImportArgs:
    base_url = "http://localhost:0"
    import_agent = "codex"
    json = False

    def __init__(self, native_ids: list[str]):
        self.native_ids = native_ids


class _AlreadyImported(_FakeClient):
    """What the server answers for a session already in Vicoa."""

    def __init__(self, appended: int):
        super().__init__()
        self.appended = appended

    def import_session(self, payload, timeout=None):
        self.imported.append(payload)
        return {
            "agent_instance_id": "vicoa-7",
            "created": False,
            "message_count": self.appended,
        }


def _cli_import(monkeypatch, client: _FakeClient) -> int:
    from vicoa.commands import local_import

    session = _session("codex", "thread-1", 1.0)
    transcript = Transcript(
        session=session, messages=[HistoryMessage("user", "hi", 1.0)]
    )
    monkeypatch.setitem(
        local_sessions.SOURCES, "codex", _FakeSource([session], transcript=transcript)
    )
    monkeypatch.setattr(local_import, "_machine_id", lambda args: "machine-1")
    monkeypatch.setattr(local_import, "_client", lambda args, key: client)
    return local_import.cmd_import(_ImportArgs(["thread-1"]), "key")


@pytest.mark.parametrize(
    ("appended", "line"),
    [
        (4, 'Updated "thread-1" as vicoa-7: 4 new messages'),
        (1, 'Updated "thread-1" as vicoa-7: 1 new message'),
        (0, 'Already in Vicoa: "thread-1" as vicoa-7'),
    ],
)
def test_import_again_says_what_came_in(monkeypatch, capsys, appended, line):
    assert _cli_import(monkeypatch, _AlreadyImported(appended)) == 0
    assert capsys.readouterr().out.strip() == line


def test_first_import_says_imported(monkeypatch, capsys):
    assert _cli_import(monkeypatch, _FakeClient()) == 0
    assert capsys.readouterr().out.strip() == 'Imported "thread-1" as vicoa-1'


def test_an_agents_own_folder_is_not_offered_for_import(home, monkeypatch):
    for folder in ("vicoa/agents/scout", "notes"):
        (home / folder).mkdir(parents=True)
    monkeypatch.setattr(
        local_sessions,
        "_collect",
        lambda *_, **__: (
            [
                _session("codex", "a", 2, cwd=str(home / "vicoa/agents/scout")),
                _session("codex", "b", 1, cwd=str(home / "notes")),
            ],
            {},
        ),
    )
    listed = local_sessions.list_pending_sessions(_FakeClient(), "machine-1")
    assert [session["native_id"] for session in listed["sessions"]] == ["b"]
