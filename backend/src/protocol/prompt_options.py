"""The ``[OPTIONS]`` block a permission prompt ends with.

    <what is being asked>
    [OPTIONS]
    1. Allow once
    2. Deny
    [/OPTIONS]

The dashboards draw one button per line; the text of the button is the reply.
"""

import re

_BLOCK = re.compile(r"\[OPTIONS\](?P<lines>.*?)\[/OPTIONS\]\s*\Z", re.S | re.I)
_NUMBERING = re.compile(r"\A\d+[.)]\s*")


def prompt_options(content: str | None) -> list[str]:
    block = _BLOCK.search(content or "")
    if block is None:
        return []
    lines = (_NUMBERING.sub("", line.strip()) for line in block["lines"].splitlines())
    return [line for line in lines if line]


def without_options(content: str) -> str:
    return _BLOCK.sub("", content).rstrip()
