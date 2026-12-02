"""Separate reasoning a model writes *inline* in its reply from the reply.

Most agents stream model reasoning on a channel of its own (ACP's
``agent_thought_chunk``), which ``acp_base`` already turns into a collapsed
"Thinking" card. That holds whenever the model server separates the reasoning
(a ``reasoning_content`` field, thinking blocks). When it doesn't, the model's
raw delimiters reach the agent, which forwards them untouched as
``agent_message_chunk`` text. Each model family has its own delimiters —
:data:`DELIMITERS` lists the ones handled:

    <think>…</think>          the common form; also <thinking>
    <mm:think>…</mm:think>    a namespaced form — MiniMax-M3; <seed:think> Seed-OSS
    [THINK]…[/THINK]          Magistral
    ◁think▷…◁/think▷          Kimi-VL-Thinking

Left alone this read badly in the transcript: the reasoning sat in the answer,
CommonMark parsed ``<mm:think>`` as an autolink (``<scheme:…>``) and drew it as
a link, ``</mm:think>`` rendered as literal text, and the one-second idle flush
often cut a single block across several messages.

:class:`InlineReasoningSplitter` is fed the reply stream chunk by chunk and
labels every piece of it as answer or reasoning, so the caller can put the
reasoning in the thinking card. It is a pure state machine; ``acp_base`` owns
the buffers. ``apps/web/lib/inline-reasoning.ts`` applies the same table and
rules to stored messages; ``tests/inline_reasoning_cases.json`` holds the
cases both must agree on.

Rules — the same for every delimiter, chosen so a reply that merely *talks
about* these tags is left intact:

- An opening delimiter counts only at the start of a line (only whitespace
  before it on that line, or the start of a segment), so a mention in inline
  code or mid-sentence is left alone; and never inside a fenced code block.
- Inside reasoning, the first closing delimiter of the same family ends it.
- A closing delimiter with no opener before it means the opener was prefilled
  by the model's chat template, so the segment's text up to that point was
  reasoning. The splitter reports that with a ``reclassify`` piece; the caller
  moves its unflushed answer text to the reasoning. Only the first such
  delimiter in a segment counts, and never one written as inline code or
  inside a fenced block.
- A delimiter split across two chunks is held back until the rest arrives.

A *segment* is the reply text between two tool calls (or a turn's start/end);
:meth:`InlineReasoningSplitter.end_segment` marks one. Reasoning never spans a
segment boundary — an unclosed block ends there.

Formats that are not delimiters around a block are deliberately not handled:
plain-prose markers ("Here is my thought process:") cannot be told apart from
a real answer, and channel-token formats are parsed by the model server.
"""

from __future__ import annotations

import re
from enum import Enum
from typing import NamedTuple


class Delimiters(NamedTuple):
    """One reasoning-delimiter family. Patterns are matched case-insensitively."""

    opener: str
    closer: str
    # Matches any text that could still grow into an opener or closer, so a
    # delimiter split across chunks is held back rather than emitted.
    partial: str


def _proper_prefixes(*literals: str) -> str:
    """A pattern matching every proper prefix of the given literals."""
    prefixes = {lit[:n] for lit in literals for n in range(1, len(lit))}
    return "|".join(re.escape(p) for p in sorted(prefixes, key=len, reverse=True))


_XML_NAME = r"(?:[A-Za-z][\w-]*:)?think(?:ing)?"

#: The delimiter families recognised. Adding a model format is one entry here,
#: the same entry in ``apps/web/lib/inline-reasoning.ts``, and its cases in
#: ``tests/inline_reasoning_cases.json``.
DELIMITERS: tuple[Delimiters, ...] = (
    # <think>, <thinking>, and namespaced forms (<mm:think>, <seed:think>).
    Delimiters(rf"<{_XML_NAME}>", rf"</{_XML_NAME}>", r"</?[\w:-]*"),
    Delimiters(r"\[THINK\]", r"\[/THINK\]", _proper_prefixes("[THINK]", "[/THINK]")),
    Delimiters(r"◁think▷", r"◁/think▷", _proper_prefixes("◁think▷", "◁/think▷")),
)

# One alternation over every family; group ``o<i>`` / ``c<i>`` names which
# family matched and whether it opens or closes.
_TOKEN_RE = re.compile(
    "|".join(
        f"(?P<o{i}>{d.opener})|(?P<c{i}>{d.closer})" for i, d in enumerate(DELIMITERS)
    ),
    re.IGNORECASE,
)
_PARTIAL_RE = re.compile(
    "|".join(f"(?:{d.partial})" for d in DELIMITERS), re.IGNORECASE
)
_MAX_PARTIAL_LEN = 24


class PieceKind(Enum):
    ANSWER = "answer"
    REASONING = "reasoning"
    # The segment's answer text so far was reasoning (orphan closer).
    RECLASSIFY = "reclassify"


class ReplyPiece(NamedTuple):
    kind: PieceKind
    text: str = ""


class InlineReasoningSplitter:
    """Streaming splitter for inline reasoning delimiters."""

    def __init__(self) -> None:
        self._clear()

    def _clear(self) -> None:
        # Index into DELIMITERS of the open reasoning block, or None.
        self._open_family: int | None = None
        # Text held back because it may be the start of a delimiter.
        self._carry = ""
        # True while the current line holds nothing but whitespace.
        self._line_blank = True
        # Last character emitted, to recognise a delimiter quoted as code.
        self._prev_char = ""
        # A delimiter has already been treated as reasoning in this segment.
        self._segment_had_reasoning = False
        # Inside a ``` fence of the answer, where delimiters are quoted.
        self._fence_open = False
        # Trailing backticks of the answer so far, to count a fence that is
        # split across chunks.
        self._tick_tail = ""

    @property
    def in_reasoning(self) -> bool:
        return self._open_family is not None

    def reset(self) -> None:
        """Forget everything — a new turn starts, or the turn was cancelled."""
        self._clear()

    def feed(self, text: str) -> list[ReplyPiece]:
        """Split one streamed chunk into answer / reasoning pieces."""
        data = self._carry + text
        self._carry = ""
        pieces: list[ReplyPiece] = []
        pos = 0
        for match in _TOKEN_RE.finditer(data):
            self._emit(pieces, data[pos : match.start()])
            pos = match.end()
            group = match.lastgroup or ""
            closing = group.startswith("c")
            family = int(group[1:])
            if self._open_family is not None:
                if closing and family == self._open_family:
                    self._open_family = None
                    self._line_blank = True
                    self._prev_char = ""
                else:
                    # Any other delimiter inside reasoning is just text.
                    self._emit(pieces, match.group(0))
            elif self._fence_open:
                self._emit(pieces, match.group(0))
            elif not closing and self._line_blank:
                self._open_family = family
                self._segment_had_reasoning = True
            elif closing and not self._segment_had_reasoning and self._prev_char != "`":
                pieces.append(ReplyPiece(PieceKind.RECLASSIFY))
                self._segment_had_reasoning = True
                self._line_blank = True
                self._prev_char = ""
            else:
                self._emit(pieces, match.group(0))

        tail = data[pos:]
        hold = _partial_start(tail)
        if hold is not None:
            self._carry = tail[hold:]
            tail = tail[:hold]
        self._emit(pieces, tail)
        return pieces

    def end_segment(self) -> list[ReplyPiece]:
        """Close the current segment (a tool call, or the end of the turn).

        Releases any held-back text and ends an unclosed reasoning block, so
        the next segment starts fresh at a line start.
        """
        pieces: list[ReplyPiece] = []
        carry, self._carry = self._carry, ""
        self._emit(pieces, carry)
        self._open_family = None
        self._line_blank = True
        self._prev_char = ""
        self._segment_had_reasoning = False
        self._fence_open = False
        self._tick_tail = ""
        return pieces

    def _emit(self, pieces: list[ReplyPiece], text: str) -> None:
        if not text:
            return
        kind = PieceKind.REASONING if self.in_reasoning else PieceKind.ANSWER
        if pieces and pieces[-1].kind is kind:
            pieces[-1] = ReplyPiece(kind, pieces[-1].text + text)
        else:
            pieces.append(ReplyPiece(kind, text))
        if kind is PieceKind.ANSWER:
            self._track_fences(text)
        if "\n" in text:
            self._line_blank = not text.rsplit("\n", 1)[1].strip()
        elif text.strip():
            self._line_blank = False
        self._prev_char = text[-1]

    def _track_fences(self, text: str) -> None:
        joined = self._tick_tail + text
        if joined.count("```") % 2:
            self._fence_open = not self._fence_open
        trailing = len(joined) - len(joined.rstrip("`"))
        self._tick_tail = "`" * (trailing % 3)


def _partial_start(tail: str) -> int | None:
    """Index where ``tail`` ends in what may be the start of a delimiter."""
    for start in range(max(0, len(tail) - _MAX_PARTIAL_LEN), len(tail)):
        if _PARTIAL_RE.fullmatch(tail, start):
            return start
    return None


__all__ = [
    "DELIMITERS",
    "Delimiters",
    "InlineReasoningSplitter",
    "PieceKind",
    "ReplyPiece",
]
