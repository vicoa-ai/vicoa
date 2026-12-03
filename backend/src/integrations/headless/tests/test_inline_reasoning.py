"""Unit tests for the inline reasoning splitter."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from integrations.headless.inline_reasoning import (
    InlineReasoningSplitter,
    PieceKind,
    ReplyPiece,
)

ANSWER = PieceKind.ANSWER
REASONING = PieceKind.REASONING
RECLASSIFY = PieceKind.RECLASSIFY

# Shared with apps/web/lib/inline-reasoning.test.ts, so the daemon and the web
# fallback cannot drift apart.
_CASES: list[dict[str, Any]] = json.loads(
    (Path(__file__).parent / "inline_reasoning_cases.json").read_text("utf-8")
)["cases"]


def _feed_all(splitter: InlineReasoningSplitter, *chunks: str) -> list[ReplyPiece]:
    pieces: list[ReplyPiece] = []
    for chunk in chunks:
        pieces.extend(splitter.feed(chunk))
    pieces.extend(splitter.end_segment())
    return pieces


def _resolve(pieces: list[ReplyPiece]) -> tuple[str, str]:
    """(reasoning, answer) as the wrapper would buffer them."""
    reasoning = answer = ""
    for piece in pieces:
        if piece.kind is REASONING:
            reasoning += piece.text
        elif piece.kind is ANSWER:
            answer += piece.text
        else:
            reasoning, answer = reasoning + answer, ""
    return reasoning.strip(), answer.strip()


def _chunked(text: str, size: int) -> list[str]:
    return [text[i : i + size] for i in range(0, len(text), size)] or [""]


@pytest.mark.parametrize("case", _CASES, ids=[c["name"] for c in _CASES])
@pytest.mark.parametrize("chunk_size", [10_000, 1, 2, 3, 7])
def test_shared_cases(case: dict[str, Any], chunk_size: int) -> None:
    """Every shared case gives the same result however the stream is cut —
    including a delimiter split across chunks."""
    pieces = _feed_all(InlineReasoningSplitter(), *_chunked(case["input"], chunk_size))
    assert _resolve(pieces) == (case["reasoning"], case["answer"])


def test_pieces_keep_stream_order() -> None:
    pieces = _feed_all(
        InlineReasoningSplitter(),
        "<mm:think>The user wants X.</mm:think>\n\nHere is X.",
    )
    assert pieces == [
        ReplyPiece(REASONING, "The user wants X."),
        ReplyPiece(ANSWER, "\n\nHere is X."),
    ]


def test_orphan_closer_is_reported_in_place() -> None:
    pieces = _feed_all(
        InlineReasoningSplitter(), "thinking it over", "</mm:think>\n\nAnswer"
    )
    assert pieces == [
        ReplyPiece(ANSWER, "thinking it over"),
        ReplyPiece(RECLASSIFY),
        ReplyPiece(ANSWER, "\n\nAnswer"),
    ]


def test_held_back_partial_delimiter_is_released_at_segment_end() -> None:
    splitter = InlineReasoningSplitter()
    assert splitter.feed("if a <") == [ReplyPiece(ANSWER, "if a ")]
    assert splitter.feed("b then") == [ReplyPiece(ANSWER, "<b then")]
    assert splitter.feed("see [TH") == [ReplyPiece(ANSWER, "see ")]
    assert splitter.feed("E docs") == [ReplyPiece(ANSWER, "[THE docs")]
    assert splitter.feed("x ◁thi") == [ReplyPiece(ANSWER, "x ")]
    assert splitter.end_segment() == [ReplyPiece(ANSWER, "◁thi")]


def test_long_angle_bracket_text_is_not_held() -> None:
    splitter = InlineReasoningSplitter()
    text = "see <" + "a" * 40
    assert splitter.feed(text) == [ReplyPiece(ANSWER, text)]


def test_unclosed_reasoning_ends_at_the_segment_boundary() -> None:
    splitter = InlineReasoningSplitter()
    assert splitter.feed("[THINK]half a thought") == [
        ReplyPiece(REASONING, "half a thought")
    ]
    assert splitter.in_reasoning
    splitter.end_segment()
    assert not splitter.in_reasoning
    assert splitter.feed("Answer") == [ReplyPiece(ANSWER, "Answer")]


def test_each_segment_may_open_with_reasoning() -> None:
    """Interleaved thinking: a block before each tool call's narration."""
    splitter = InlineReasoningSplitter()
    first = _feed_all(splitter, "<mm:think>a</mm:think>Let me check.")
    second = _feed_all(splitter, "<mm:think>b</mm:think>Found it.")
    assert _resolve(first) == ("a", "Let me check.")
    assert _resolve(second) == ("b", "Found it.")


def test_reset_clears_reasoning_state() -> None:
    splitter = InlineReasoningSplitter()
    splitter.feed("<think>cancelled mid-thought <mm")
    splitter.reset()
    assert not splitter.in_reasoning
    assert splitter.end_segment() == []
