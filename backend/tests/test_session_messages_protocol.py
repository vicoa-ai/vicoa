"""The header line that marks a message another agent session wrote."""

import pytest

from protocol.session_messages import (
    format_session_message,
    has_session_header,
    parse_session_message,
)

SESSION_ID = "11111111-2222-3333-4444-555555555555"


def test_header_names_the_sender_and_survives_a_round_trip() -> None:
    content = format_session_message(SESSION_ID, 'Fix "login"\n bug', "Done.\n\nMore.")

    assert content.splitlines()[0] == (
        f'[From agent session "Fix "login" bug" ({SESSION_ID})]'
    )
    parsed = parse_session_message(content)
    assert parsed is not None
    assert parsed.session_id == SESSION_ID
    assert parsed.title == 'Fix "login" bug'
    assert parsed.body == "Done.\n\nMore."


def test_a_session_without_a_title() -> None:
    content = format_session_message(SESSION_ID, None, "Done.")

    assert content == f"[From agent session ({SESSION_ID})]\nDone."
    parsed = parse_session_message(content)
    assert parsed is not None and parsed.title is None


def test_a_long_title_is_cut() -> None:
    parsed = parse_session_message(format_session_message(SESSION_ID, "x" * 500, "b"))
    assert parsed is not None and parsed.title is not None
    assert len(parsed.title) == 120


@pytest.mark.parametrize(
    "content",
    [
        "",
        None,
        "Allow once",
        "[From agent session x] hi",
        f"I got this: [From agent session ({SESSION_ID})]\nDone.",
    ],
)
def test_ordinary_text_is_not_a_session_message(content: str | None) -> None:
    assert not has_session_header(content)
    assert parse_session_message(content) is None
