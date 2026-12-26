from __future__ import annotations

import json
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest

from vicoa.local_sessions import antigravity
from vicoa.local_sessions.types import LocalSessionNotFound


def _step(kind: str, minute: int, **fields: Any) -> dict[str, Any]:
    source = {"USER_INPUT": "USER_EXPLICIT", "SYSTEM_MESSAGE": "SYSTEM"}
    return {
        "source": source.get(kind, "MODEL"),
        "type": kind,
        "status": "DONE",
        "created_at": f"2026-11-14T09:{minute:02}:00Z",
        **fields,
    }


def _prompt(text: str, minute: int = 0) -> dict[str, Any]:
    wrapped = (
        f"<USER_REQUEST>\n{text}\n</USER_REQUEST>\n"
        "<ADDITIONAL_METADATA>\nThe current local time is…\n</ADDITIONAL_METADATA>"
    )
    return _step("USER_INPUT", minute, content=wrapped)


def _call(name: str, **args: Any) -> dict[str, Any]:
    return {"name": name, "args": {k: json.dumps(v) for k, v in args.items()}}


class FakeAntigravity:
    def __init__(self, home: Path) -> None:
        self.root = home / ".gemini" / "antigravity-cli"
        self.root.mkdir(parents=True)
        self.run(
            "CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, "
            "preview TEXT, last_modified_time datetime, workspace_uris TEXT, "
            "parent_conversation_id TEXT)"
        )

    def run(self, sql: str, *args: object) -> None:
        with closing(sqlite3.connect(self.root / "conversation_summaries.db")) as db:
            with db:
                db.execute(sql, args)

    def conversation(
        self,
        folders: list[str],
        steps: list[dict[str, Any]],
        *,
        preview: str = "Cap the retries",
        changed: str = "2026-11-14 09:30:00.123456+00:00",
        parent: str = "",
        log: str = "transcript.jsonl",
    ) -> str:
        native_id = str(uuid4())
        self.run(
            "INSERT INTO conversation_summaries VALUES (?, '', ?, ?, ?, ?)",
            *(native_id, preview, changed),
            json.dumps([Path(folder).as_uri() for folder in folders]),
            parent,
        )
        if steps:
            self.log(native_id, steps, log)
        return native_id

    def log(self, native_id: str, steps: list[dict[str, Any]], name: str) -> None:
        logs = self.root / "brain" / native_id / ".system_generated" / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        (logs / name).write_text("".join(json.dumps(step) + "\n" for step in steps))


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    return tmp_path


@pytest.fixture
def agy(home: Path) -> FakeAntigravity:
    return FakeAntigravity(home)


def _rows(steps: list[dict[str, Any]]) -> list[tuple[str, str]]:
    return [(r.sender, r.content) for r in antigravity.convert_entries(steps)]


def test_lists_conversations_with_a_folder(agy, home):
    repo = str(home / "my repo")
    attachments = str(home / ".vicoa" / "attachments" / "some-session")
    first = agy.conversation([attachments, repo], [_prompt("Cap the retries")])
    later = agy.conversation(
        [str(home / "web")],
        [_prompt("Fix login")],
        preview="Fix login\nIt loops",
        changed="2026-11-15 10:00:00+00:00",
    )
    agy.conversation([], [_prompt("No folder")])
    agy.conversation(["/"], [_prompt("The root is no folder")])
    agy.conversation([repo], [])
    agy.conversation([repo], [_prompt("A sub-agent")], parent=first)

    listed = antigravity.list_sessions()
    assert [(s.native_id, s.title, s.cwd) for s in listed] == [
        (later, "Fix login", str(home / "web")),
        (first, "Cap the retries", repo),
    ]
    assert listed[1].created_at == antigravity.seconds("2026-11-14T09:00:00Z")
    assert listed[1].updated_at == antigravity.seconds("2026-11-14T09:30:00.123456Z")
    assert listed[1].source_label is None

    assert [s.native_id for s in antigravity.list_sessions(directory=repo)] == [first]
    assert len(antigravity.list_sessions(limit=1)) == 1


def test_transcript_rows():
    denied = (
        'permission check failed for write_file "/repo/b.ts": user denied permission'
    )
    assert _rows(
        [
            _prompt("Cap the retries"),
            _step("SYSTEM_MESSAGE", 1, content="Your subagents were stopped"),
            _step(
                "PLANNER_RESPONSE",
                1,
                thinking="Look at the loop.",
                content="Looking.",
                tool_calls=[
                    _call("run_command", CommandLine="pwd", Cwd="/repo"),
                    _call("view_file", AbsolutePath="/repo/a.ts"),
                    _call("write_to_file", TargetFile="/repo/b.ts", CodeContent="x"),
                ],
            ),
            _step("GENERIC", 2, content="The command exited with code 0."),
            _step("GENERIC", 2, content="File Path: `a.ts`"),
            _step("GENERIC", 2, status="ERROR", content="…", error=denied),
            _step("PLANNER_RESPONSE", 3, content="Done."),
        ]
    ) == [
        ("user", "Cap the retries"),
        ("agent", "Look at the loop."),
        ("agent", "Looking."),
        ("agent", "🔧 Using tool: Bash - `pwd`"),
        ("agent", "🔧 Using tool: Read - `/repo/a.ts`"),
        ("agent", "🔧 Using tool: **Write** - `/repo/b.ts`"),
        ("agent", "⛔ Permission denied — **Write** - `/repo/b.ts`"),
        ("agent", "Done."),
    ]


def test_reads_the_log_with_long_texts_left_whole(agy, home):
    native_id = agy.conversation([str(home / "repo")], [_prompt("Cap the <cut>")])
    agy.log(native_id, [_prompt("Cap the retries")], "transcript_full.jsonl")
    transcript = antigravity.read_transcript(native_id)
    assert [row.content for row in transcript.messages] == ["Cap the retries"]


def test_config_is_the_last_replys_model(agy, home):
    steps = [
        _prompt("Go"),
        _step("PLANNER_RESPONSE", 1, content="A", model="gemini-3.7-flash-low"),
        _step("PLANNER_RESPONSE", 2, content="B", model="gemini-3.8-flash-high"),
    ]
    native_id = agy.conversation([str(home / "repo")], steps)
    transcript = antigravity.read_transcript(native_id)
    assert transcript.config == {"model": "gemini-3.8-flash-high"}
    assert antigravity.recorded_config([_prompt("Go")]) == {}


def test_knows_its_own_ids(agy, home):
    native_id = agy.conversation([str(home / "repo")], [_prompt("Go")])
    assert antigravity.has_session(native_id)
    for other in (str(uuid4()), "ses_a", "../../brain"):
        assert not antigravity.has_session(other)
        with pytest.raises(LocalSessionNotFound):
            antigravity.read_transcript(other)


def test_a_machine_without_antigravity_has_no_sessions(home):
    assert antigravity.list_sessions() == []
    assert not antigravity.has_session(str(uuid4()))
