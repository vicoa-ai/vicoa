"""Text that Postgres (the cloud) and SQLite (the desktop) can both keep.

A JSON string can carry two things they can't:

- A lone UTF-16 surrogate. JSON can escape one on its own (`"\\udc80"`), and
  Python makes them itself when it decodes bytes that are not UTF-8 with
  `surrogateescape` (command-line arguments, and stdin under a C or POSIX
  locale), so a client can send one without meaning to. Python's JSON decoder
  joins a valid pair into one character, so a surrogate left in a `str` is
  always a lone one, and it can't be encoded as UTF-8: the insert fails on
  both.
- NUL (`"\\u0000"`): valid JSON and valid UTF-8, but Postgres refuses it in
  text, so the insert fails. Agent output can carry one (a tool printing a
  binary file). SQLite would store it, but gets the same text as the cloud.
"""

import re

_UNSTORABLE = re.compile("[\x00\ud800-\udfff]")

REPLACEMENT_CHARACTER = "\ufffd"


def replace_unstorable(text: str) -> str:
    """Swap each lone surrogate and each NUL for U+FFFD.

    U+FFFD is what a UTF-8 decoder shows for a byte it can't read. One
    character replaces one, so length limits hold as sent.
    """
    return _UNSTORABLE.sub(REPLACEMENT_CHARACTER, text)
