"""Edits to an agent's memory: a small Markdown document of one-line notes.

A person edits the whole text, an agent adds and drops single lines, and both
may happen at once, so every edit here is by line.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from difflib import SequenceMatcher

#: The document is part of the agent's instructions in every session, so it has
#: to stay small: around 2,000 tokens.
MEMORY_MAX_CHARS = 8_000
MEMORY_LINE_MAX_CHARS = 500

_BULLET = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+")
_HEADING = re.compile(r"^#{1,6}\s+(?P<title>.*?)\s*#*\s*$")


class MemoryFull(ValueError):
    def __init__(self) -> None:
        super().__init__(
            f"Memory is full ({MEMORY_MAX_CHARS} characters). Merge or remove "
            "lines first."
        )


class MemoryLineRefused(ValueError):
    """The line can't be remembered or forgotten as given; the message says why."""


def note_text(line: str) -> str:
    """A line's words: no bullet, no line breaks."""
    return " ".join(_BULLET.sub("", line).split())


def note_count(content: str) -> int:
    """How many lines of memory there are. Headings are not counted."""
    return sum(
        1 for line in content.splitlines() if line.strip() and not _HEADING.match(line)
    )


def tidy(content: str) -> str:
    """The stored form: no trailing spaces, no blank lines at the ends."""
    return "\n".join(line.rstrip() for line in content.splitlines()).strip("\n")


def check_size(content: str) -> str:
    if len(content) > MEMORY_MAX_CHARS:
        raise MemoryFull()
    return content


def _same(a: str, b: str) -> bool:
    return note_text(a).casefold() == note_text(b).casefold()


def _section_title(line: str) -> str | None:
    match = _HEADING.match(line)
    return match["title"].casefold() if match else None


def _end_of_block(lines: Sequence[str], start: int) -> int:
    """Where to insert at the end of the block that starts at `start`: after its
    last line that isn't blank, before the next heading."""
    end = start
    for index in range(start, len(lines)):
        if _HEADING.match(lines[index]):
            break
        if lines[index].strip():
            end = index + 1
    return end


def add_line(content: str, note: str, section: str | None = None) -> str:
    """Add a note, under `section` when one is named (made if it isn't there).

    A note the document already has is left where it is.
    """
    text = note_text(note)
    if not text:
        raise MemoryLineRefused("There is nothing to remember.")
    if len(text) > MEMORY_LINE_MAX_CHARS:
        raise MemoryLineRefused(
            f"A line of memory is at most {MEMORY_LINE_MAX_CHARS} characters. "
            "Keep the fact and leave out the story."
        )
    lines = tidy(content).splitlines()
    if any(_same(line, text) for line in lines if not _HEADING.match(line)):
        return tidy(content)
    bullet = f"- {text}"
    wanted = note_text(section or "").lstrip("# ").strip()
    if not wanted:
        at = _end_of_block(lines, 0)
        lines.insert(at, bullet)
        if at + 1 < len(lines) and lines[at + 1].strip():
            lines.insert(at + 1, "")
        return check_size(tidy("\n".join(lines)))
    for index, line in enumerate(lines):
        if _section_title(line) == wanted.casefold():
            lines.insert(_end_of_block(lines, index + 1), bullet)
            return check_size(tidy("\n".join(lines)))
    if lines:
        lines.append("")
    lines += [f"## {wanted}", bullet]
    return check_size(tidy("\n".join(lines)))


def remove_line(content: str, note: str) -> tuple[str, str]:
    """Drop the note `note` names, by its text or by a part only it has.

    Returns the new document and the text of what was dropped.
    """
    text = note_text(note)
    if not text:
        raise MemoryLineRefused("Say which line to forget.")
    lines = tidy(content).splitlines()
    notes = [
        index
        for index, line in enumerate(lines)
        if line.strip() and not _HEADING.match(line)
    ]
    matches = [index for index in notes if _same(lines[index], text)]
    if not matches:
        matches = [
            index
            for index in notes
            if text.casefold() in note_text(lines[index]).casefold()
        ]
    if not matches:
        raise MemoryLineRefused("No line of memory says that.")
    if len(matches) > 1:
        found = "\n".join(f"- {note_text(lines[index])}" for index in matches)
        raise MemoryLineRefused(f"More than one line says that. Name one:\n{found}")
    dropped = note_text(lines.pop(matches[0]))
    return tidy("\n".join(_without_empty_section(lines, matches[0]))), dropped


def _without_empty_section(lines: list[str], at: int) -> list[str]:
    """`lines` without the heading above `at` if nothing is left under it."""
    heading = next(
        (index for index in range(at - 1, -1, -1) if lines[index].strip()), None
    )
    if heading is None or not _HEADING.match(lines[heading]):
        return lines
    following = next((line for line in lines[at:] if line.strip()), None)
    if following is not None and not _HEADING.match(following):
        return lines
    return lines[:heading] + lines[at:]


def merge(base: str, current: str, edited: str) -> str:
    """`edited`, which someone wrote starting from `base`, with what changed
    between `base` and `current` meanwhile."""
    base, current, edited = tidy(base), tidy(current), tidy(edited)
    if current == base or current == edited:
        return edited
    if edited == base:
        return current
    result = edited.splitlines()
    before, after = base.splitlines(), current.splitlines()
    changes = SequenceMatcher(a=before, b=after, autojunk=False).get_opcodes()
    for tag, old_start, old_end, new_start, new_end in changes:
        if tag == "equal":
            continue
        for line in before[old_start:old_end]:
            if line.strip() and line not in after and line in result:
                result.remove(line)
        added = [
            line
            for line in after[new_start:new_end]
            if line.strip() and line not in before and line not in result
        ]
        if added:
            at = _after_anchor(result, after[:new_start])
            result[at:at] = added
    return tidy("\n".join(result))


def _after_anchor(lines: Sequence[str], preceding: Sequence[str]) -> int:
    """Where lines that followed `preceding` belong in `lines`."""
    for line in reversed(preceding):
        if line.strip() and line in lines:
            return len(lines) - list(reversed(lines)).index(line)
    return len(lines)


def line_changes(before: str, after: str) -> tuple[list[str], list[str]]:
    """The lines that were added and the ones removed, blank ones aside."""
    old = [line for line in before.splitlines() if line.strip()]
    new = [line for line in after.splitlines() if line.strip()]
    added: list[str] = []
    removed: list[str] = []
    for tag, i1, i2, j1, j2 in SequenceMatcher(
        a=old, b=new, autojunk=False
    ).get_opcodes():
        if tag != "equal":
            removed += old[i1:i2]
            added += new[j1:j2]
    return added, removed
