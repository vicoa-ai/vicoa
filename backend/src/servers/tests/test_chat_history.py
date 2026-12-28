from datetime import datetime, timedelta

import servers.chat_history as chat_history_module
from servers.chat_history import ChatRow, render_history

START = datetime(2026, 1, 5, 10, 0)


def _user(content: str, minute: int = 0, **metadata) -> ChatRow:
    return ChatRow(True, content, metadata, START + timedelta(minutes=minute))


def _agent(content: str, minute: int = 0, **metadata) -> ChatRow:
    return ChatRow(False, content, metadata, START + timedelta(minutes=minute))


def _body(rows: list[ChatRow], **options) -> list[str]:
    text = render_history(rows, **options)
    assert text is not None
    assert text.startswith("<chat-history>\n") and text.endswith("\n</chat-history>")
    return text.split("\n\n", 1)[1].removesuffix("\n</chat-history>").split("\n")


def test_it_tells_who_said_what_and_which_files_changed():
    rows = [
        _user("Fix the login"),
        _agent("🔧 Using tool: Bash - `npm test`"),
        _agent("🔧 Using tool: **Edit** - `/repo/src/login.ts`\n\n```diff\n+x\n```"),
        _agent("Fixed it."),
        _agent("🔧 Using tool: **Write** - `/repo/src/login.test.ts`"),
        _user("Thanks"),
    ]

    assert _body(rows, directory="/repo") == [
        "User: Fix the login",
        "Agent: Fixed it.",
        "  [edited: src/login.ts, src/login.test.ts]",
        "User: Thanks",
    ]


def test_a_question_is_told_with_its_options_and_the_answer():
    rows = [
        _agent(
            "🔧 Using tool: AskUserQuestion",
            ask_user_question={
                "questions": [
                    {"question": "Which one?", "options": [{"label": "A"}, {}]}
                ]
            },
        ),
        _user('Q: Which one?\nA: A\n{"type":"control","action":"persist_only"}'),
    ]

    assert _body(rows) == ["Agent: Which one? (A)", "User: Q: Which one?", "A: A"]


def test_settings_and_messages_nobody_answered_are_left_out():
    rows = [
        _user("Hello"),
        _user('Model: Opus {"type":"control","setting":"model","value":"opus"}'),
        _user("later", queue={"status": "queued"}),
        _user("never mind", queue={"status": "cancelled"}),
        _user("to Codex", run_with={"agent": "codex", "failed": True}),
        _agent("Waiting for your input..."),
    ]

    assert _body(rows) == ["User: Hello"]


def test_nothing_said_is_no_history():
    assert render_history([_agent("🔧 Using tool: Bash - `ls`")]) is None


def test_a_long_message_is_cut_and_the_oldest_ones_go_first(monkeypatch):
    monkeypatch.setattr(chat_history_module, "MAX_ENTRY_CHARS", 10)
    monkeypatch.setattr(chat_history_module, "MAX_TOTAL_CHARS", 50)

    body = _body([_user("first"), _agent("second"), _user("x" * 50)])

    assert body == [
        "… earlier messages omitted …",
        "Agent: second",
        "User: xxxxxxxxxx",
        "… (truncated)",
    ]


def test_a_queued_message_counts_from_when_the_agent_got_it():
    queued = _user(
        "next", 1, queue={"status": "consumed", "consumed_at": "2026-01-05T10:05:00Z"}
    )

    assert queued.said_at == START + timedelta(minutes=5)
