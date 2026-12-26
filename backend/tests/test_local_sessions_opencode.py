from __future__ import annotations

import json
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest

from vicoa.local_sessions import opencode
from vicoa.local_sessions.types import LocalSessionError, LocalSessionNotFound

START = 1_793_000_000_000


class FakeOpenCode:
    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True)
        self.path = path
        self.count = 0
        self.run("PRAGMA journal_mode=WAL")
        self.run(
            "CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, "
            "directory TEXT, title TEXT, revert TEXT, time_created INTEGER, "
            "time_updated INTEGER, time_archived INTEGER)"
        )
        self.run(
            "CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, "
            "time_created INTEGER, data TEXT)"
        )
        self.run(
            "CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, "
            "session_id TEXT, data TEXT)"
        )

    def run(self, sql: str, *args: object) -> None:
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute(sql, args)

    def session(
        self,
        session_id: str,
        directory: str,
        *,
        title: str = "Cap the retries",
        updated: int = START,
        parent: str | None = None,
        archived: int | None = None,
        prompt: str | None = "Cap the retries",
    ) -> str:
        self.run(
            "INSERT INTO session VALUES (?, ?, ?, ?, NULL, ?, ?, ?)",
            *(session_id, parent, directory, title, START, updated, archived),
        )
        if prompt is not None:
            self.message(session_id, "user", [{"type": "text", "text": prompt}])
        return session_id

    def message(
        self, session_id: str, role: str, parts: list[dict[str, Any]], **data: Any
    ) -> str:
        self.count += 1
        message_id = f"msg_{self.count:04}"
        at = START + self.count * 1000
        body = {"role": role, "time": {"created": at}, **data}
        self.run(
            "INSERT INTO message VALUES (?, ?, ?, ?)",
            *(message_id, session_id, at, json.dumps(body)),
        )
        for index, part in enumerate(parts):
            self.run(
                "INSERT INTO part VALUES (?, ?, ?, ?)",
                f"prt_{self.count:04}_{index}",
                *(message_id, session_id, json.dumps(part)),
            )
        return message_id


@pytest.fixture
def store(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> FakeOpenCode:
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "data"))
    return FakeOpenCode(tmp_path / "data" / "opencode" / "opencode.db")


def _tool(tool: str, at: int, end: int, **state: Any) -> dict[str, Any]:
    timed = {"status": "completed", "time": {"start": at, "end": end}, **state}
    return {"type": "tool", "tool": tool, "state": timed}


def _rows(session_id: str) -> list[tuple[str, str]]:
    messages = opencode.read_transcript(session_id).messages
    return [(row.sender, row.content) for row in messages]


def test_lists_what_a_person_can_pick_up_again(store, tmp_path):
    repo = str(tmp_path / "repo")
    store.session("ses_old", repo, updated=START + 1)
    store.session("ses_new", repo + "/web", title="Fix login", updated=START + 9)
    store.session("ses_sub", repo, parent="ses_new")
    store.session("ses_archived", repo, archived=START)
    store.session("ses_never_used", repo, prompt=None)
    store.session("ses_elsewhere", str(tmp_path / "other"), updated=START + 5)

    listed = opencode.list_sessions()
    assert [(s.native_id, s.title) for s in listed] == [
        ("ses_new", "Fix login"),
        ("ses_elsewhere", "Cap the retries"),
        ("ses_old", "Cap the retries"),
    ]
    assert listed[0].updated_at == (START + 9) / 1000
    assert listed[0].source_label is None

    in_repo = opencode.list_sessions(directory=repo)
    assert [s.native_id for s in in_repo] == ["ses_new", "ses_old"]
    assert len(opencode.list_sessions(limit=1)) == 1


def test_a_session_opencode_has_not_titled_shows_its_first_prompt(store, tmp_path):
    store.session(
        "ses_a",
        str(tmp_path),
        title="New session - 2026-11-14T09:00:00.000Z",
        prompt="Why is the build slow?\nIt takes minutes.",
    )
    assert opencode.list_sessions()[0].title == "Why is the build slow?"


def test_transcript_rows(store, tmp_path):
    store.session("ses_a", str(tmp_path), prompt=None)
    store.message(
        "ses_a",
        "user",
        [
            {"type": "text", "text": "Cap the retries in @retry.ts"},
            {"type": "text", "text": "the file's contents", "synthetic": True},
            {"type": "file", "mime": "text/plain"},
        ],
    )
    store.message(
        "ses_a",
        "assistant",
        [
            {"type": "step-start"},
            {"type": "reasoning", "text": "Look at the loop.", "time": {}},
            {"type": "text", "text": "Capping at 5."},
            _tool("bash", START + 9000, START + 9050, input={"command": "npm test"}),
            _tool(
                "edit",
                START + 9100,
                START + 9200,
                status="error",
                input={"filePath": "retry.ts", "oldString": "9", "newString": "5"},
                error="Could not find oldString in the file.",
            ),
            _tool("read", START + 9300, START + 9400, output="contents"),
            {"type": "step-finish"},
        ],
    )
    store.message("ses_a", "user", [{"type": "file", "mime": "image/png"}])

    messages = opencode.read_transcript("ses_a").messages
    assert [(row.sender, row.content.split("\n")[0]) for row in messages] == [
        ("user", "Cap the retries in @retry.ts"),
        ("agent", "Look at the loop."),
        ("agent", "Capping at 5."),
        ("agent", "🔧 Using tool: Bash - `npm test`"),
        ("agent", "🔧 Using tool: **Edit** - `retry.ts`"),
        ("agent", "⚠️ Tool failed: Could not find oldString in the file."),
        ("agent", "🔧 Using tool: Read - `unknown`"),
        ("user", "[Image]"),
    ]
    assert messages[1].metadata == {"thinking": {"source": "opencode"}}
    assert "+ 5" in messages[4].content


def test_a_reply_keeps_its_order_when_times_are_missing_or_early(store, tmp_path):
    store.session("ses_a", str(tmp_path))
    store.message(
        "ses_a",
        "assistant",
        [
            {"type": "text", "text": "Looking."},
            _tool("read", START, START),
            {"type": "text", "text": "Done."},
        ],
        error={"name": "APIError", "data": {"message": "No credits left"}},
    )
    times = [row.created_at for row in opencode.read_transcript("ses_a").messages]
    assert times == sorted(times)


def test_a_failed_reply_says_why_and_a_stopped_one_does_not(store, tmp_path):
    store.session("ses_a", str(tmp_path))
    failed = {"name": "APIError", "data": {"message": "No credits left"}}
    store.message("ses_a", "assistant", [], error=failed)
    store.message("ses_a", "assistant", [], error={"name": "MessageAbortedError"})
    assert _rows("ses_a") == [
        ("user", "Cap the retries"),
        ("agent", "This turn failed: No credits left"),
    ]


def test_leaves_out_undone_turns_and_compaction_summaries(store, tmp_path):
    store.session("ses_a", str(tmp_path))
    store.message("ses_a", "assistant", [{"type": "text", "text": "Done."}])
    store.message(
        "ses_a", "assistant", [{"type": "text", "text": "So far: …"}], summary=True
    )
    undone = store.message("ses_a", "user", [{"type": "text", "text": "Undo me"}])
    store.message("ses_a", "assistant", [{"type": "text", "text": "Undone too"}])
    store.run(
        "UPDATE session SET revert = ? WHERE id = 'ses_a'",
        json.dumps({"messageID": undone}),
    )
    assert _rows("ses_a") == [("user", "Cap the retries"), ("agent", "Done.")]


def test_config_is_that_of_the_last_prompt(store, tmp_path):
    store.session("ses_a", str(tmp_path), prompt=None)
    prompt = [{"type": "text", "text": "Go on"}]
    model = {"providerID": "openrouter", "modelID": "vendor/model-a"}
    store.message("ses_a", "user", prompt, agent="plan", model=model)
    assert opencode.read_transcript("ses_a").config == {
        "model": "openrouter/vendor/model-a",
        "opencode_mode": "plan",
    }

    newer = {"providerID": "opencode", "modelID": "big-pickle", "variant": "high"}
    store.message("ses_a", "user", prompt, agent="build", model=newer)
    assert opencode.read_transcript("ses_a").config == {
        "model": "opencode/big-pickle",
        "thinking_effort": "high",
        "opencode_mode": "build",
    }

    store.message(
        "ses_a", "user", prompt, agent="build", model=newer | {"variant": "default"}
    )
    assert "thinking_effort" not in opencode.read_transcript("ses_a").config


def test_knows_its_own_ids(store, tmp_path):
    store.session("ses_a", str(tmp_path))
    assert opencode.has_session("ses_a")
    assert not opencode.has_session("ses_b")
    with pytest.raises(LocalSessionNotFound):
        opencode.read_transcript("ses_b")


def test_a_machine_without_opencode_has_no_sessions(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path))
    assert opencode.list_sessions() == []
    assert not opencode.has_session("ses_a")


def test_a_layout_it_does_not_know_is_reported(store):
    store.run("ALTER TABLE session RENAME TO sessions")
    with pytest.raises(LocalSessionError, match="keeps its sessions differently"):
        opencode.list_sessions()


def test_never_writes_to_opencodes_database(store, tmp_path):
    store.session("ses_a", str(tmp_path))
    with closing(opencode.open_read_only(store.path, "OpenCode")) as db:
        with pytest.raises(sqlite3.OperationalError, match="readonly"):
            db.execute("DELETE FROM session")
