"""The commands a saved agent keeps itself up to date with, which run without asking.

`vicoa agent remember|forget|memory|instructions|report` write to the agent's own
text in Vicoa, where the user sees each change and can take it back. A prompt for
every note would only get in the way, so a runner answers it itself.

It does so for one such command on its own, with nothing in it that the shell
would expand, chain or redirect. Anything else is asked as usual.
"""

from __future__ import annotations

import re
import shlex

_SUBCOMMANDS = frozenset({"remember", "forget", "memory", "instructions", "report"})
#: These name another server, another account or another agent.
_REACHES_FURTHER = ("--base-url", "--api-key", "--agent-profile")

#: `<<'EOF'` at the end of the first line. Quoted, so that nothing in the text
#: that follows is expanded.
_HERE_DOCUMENT = re.compile(r"<<\s*(?P<quote>['\"])(?P<end>[A-Za-z_]\w*)(?P=quote)\s*$")
_SHELL_SYNTAX = frozenset("$`\\;&|<>(){}*?[]~!\n#")
_EXPANDS_IN_DOUBLE_QUOTES = frozenset("$`")


def is_own_upkeep(command: object) -> bool:
    if not isinstance(command, str):
        return False
    line = _without_here_document(command.strip())
    if line is None or not _is_plain(line):
        return False
    words = shlex.split(line)
    return (
        words[:2] == ["vicoa", "agent"]
        and len(words) > 2
        and words[2] in _SUBCOMMANDS
        and not any(map(_reaches_further, words[3:]))
    )


def _reaches_further(word: str) -> bool:
    # argparse takes any beginning of an option for the whole of it.
    name = word.split("=", 1)[0]
    return len(name) > 2 and any(option.startswith(name) for option in _REACHES_FURTHER)


def _without_here_document(command: str) -> str | None:
    """The command line itself. None when its text doesn't end the command."""
    first, _, rest = command.partition("\n")
    found = _HERE_DOCUMENT.search(first)
    if found is None:
        return command
    text = rest.split("\n")
    if found["end"] not in text or text.index(found["end"]) != len(text) - 1:
        return None
    return first[: found.start()].rstrip()


def _is_plain(line: str) -> bool:
    """Whether the shell passes every word on as it is written."""
    quote = ""
    escaped = False
    for char in line:
        if escaped:
            escaped = False
        elif quote == "'":
            quote = "" if char == "'" else quote
        elif quote == '"':
            if char in _EXPANDS_IN_DOUBLE_QUOTES:
                return False
            escaped = char == "\\"
            quote = "" if char == '"' else quote
        elif char in "'\"":
            quote = char
        elif char in _SHELL_SYNTAX:
            return False
    return not quote and not escaped
