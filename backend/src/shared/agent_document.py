"""Edits to an agent's own documents, its instructions and its memory: small
Markdown texts.

A person edits the whole text, an agent adds and drops single lines, and both
may happen at once, so every edit here is by line.
"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Sequence
from difflib import SequenceMatcher

#: One line an agent adds. A person may write longer ones.
LINE_MAX_CHARS = 500

_BULLET = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+")
_HEADING = re.compile(r"^#{1,6}\s+(?P<title>.*?)\s*#*\s*$")


class LineRefused(ValueError):
    """The line can't be added or dropped as given; the message says why."""


def note_text(line: str) -> str:
    """A line's words: no bullet, no line breaks."""
    return " ".join(_BULLET.sub("", line).split())


def note_count(content: str) -> int:
    """How many lines there are. Headings are not counted."""
    return sum(
        1 for line in content.splitlines() if line.strip() and not _HEADING.match(line)
    )


def tidy(content: str) -> str:
    """The stored form: no trailing spaces, no blank lines at the ends."""
    return "\n".join(line.rstrip() for line in content.splitlines()).strip("\n")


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


def add_line(
    content: str, note: str, section: str | None = None, *, at_end: bool = False
) -> str:
    """Add a note, under `section` when one is named (made if it isn't there).
    Without one it goes above the first heading, or last with `at_end`.

    A note the document already has is left where it is.
    """
    text = note_text(note)
    if not text:
        raise LineRefused("There is nothing to add.")
    if len(text) > LINE_MAX_CHARS:
        raise LineRefused(
            f"A line is at most {LINE_MAX_CHARS} characters. Keep the fact and "
            "leave out the story."
        )
    lines = tidy(content).splitlines()
    if any(_same(line, text) for line in lines if not _HEADING.match(line)):
        return tidy(content)
    bullet = f"- {text}"
    wanted = note_text(section or "").lstrip("# ").strip()
    if not wanted and at_end:
        if lines and not _BULLET.match(lines[-1]):
            lines.append("")
        return tidy("\n".join([*lines, bullet]))
    if not wanted:
        at = _end_of_block(lines, 0)
        lines.insert(at, bullet)
        if at + 1 < len(lines) and lines[at + 1].strip():
            lines.insert(at + 1, "")
        return tidy("\n".join(lines))
    for index, line in enumerate(lines):
        if _section_title(line) == wanted.casefold():
            lines.insert(_end_of_block(lines, index + 1), bullet)
            return tidy("\n".join(lines))
    if lines:
        lines.append("")
    lines += [f"## {wanted}", bullet]
    return tidy("\n".join(lines))


def remove_line(
    content: str, note: str, *, bullets_only: bool = False
) -> tuple[str, str]:
    """Drop the note `note` names, by its text or by a part only it has.

    Returns the new document and the text of what was dropped.
    """
    text = note_text(note)
    if not text:
        raise LineRefused("Say which line.")
    lines = tidy(content).splitlines()
    notes = [
        index
        for index, line in enumerate(lines)
        if (
            _BULLET.match(line)
            if bullets_only
            else line.strip() and not _HEADING.match(line)
        )
    ]
    matches = [index for index in notes if _same(lines[index], text)]
    if not matches:
        matches = [
            index
            for index in notes
            if text.casefold() in note_text(lines[index]).casefold()
        ]
    if not matches:
        raise LineRefused("No line says that.")
    if len(matches) > 1:
        found = "\n".join(f"- {note_text(lines[index])}" for index in matches)
        raise LineRefused(f"More than one line says that. Name one:\n{found}")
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


def under_headings(content: str, wanted: Sequence[str]) -> list[str]:
    """The lines `wanted` of `content`, in its order, with the heading each group
    stands under."""
    left = Counter(wanted)
    picked: list[str] = []
    heading: str | None = None
    for line in content.splitlines():
        if _HEADING.match(line):
            heading = line
        if not left[line]:
            continue
        left[line] -= 1
        if heading is not None:
            if heading != line:
                picked.append(heading)
            heading = None
        picked.append(line)
    return picked


def _opening(lines: Sequence[str]) -> tuple[int, int] | None:
    """Where the first paragraph is, headings above it aside."""
    start = next(
        (
            i
            for i, line in enumerate(lines)
            if line.strip() and not _HEADING.match(line)
        ),
        None,
    )
    if start is None:
        return None
    if _BULLET.match(lines[start]):
        return start, start + 1
    end = start + 1
    while end < len(lines) and lines[end].strip():
        if _HEADING.match(lines[end]) or _BULLET.match(lines[end]):
            break
        end += 1
    return start, end


def opening(content: str) -> str | None:
    """The first paragraph as one line: what a document says it is about."""
    lines = tidy(content).splitlines()
    found = _opening(lines)
    return note_text(" ".join(lines[slice(*found)])) if found else None


def with_opening(content: str, text: str | None) -> str:
    """`content` with `text` for its first paragraph."""
    lines = tidy(content).splitlines()
    start, end = _opening(lines) or (len(lines), len(lines))
    if start == end and lines:
        lines.append("")
        start = end = len(lines)
    lines[start:end] = tidy(text or "").splitlines()
    return tidy("\n".join(lines))


def join_paragraphs(*parts: str | None) -> str:
    return "\n\n".join(filter(None, (tidy(part or "") for part in parts)))
