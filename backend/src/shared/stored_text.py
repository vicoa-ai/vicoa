"""Text a Postgres text column can hold.

Two things a JSON string can carry don't fit in one:

- A lone UTF-16 surrogate. JSON can escape one on its own (`"\\udc80"`), and
  Python makes them itself when it decodes bytes that are not UTF-8 with
  `surrogateescape` (command-line arguments, and stdin under a C or POSIX
  locale), so a client can send one without meaning to. Python's JSON decoder
  joins a valid pair into one character, so a surrogate left in a `str` is
  always a lone one, and it can't be encoded as UTF-8.
- NUL (`"\\u0000"`): valid JSON and valid UTF-8, but Postgres refuses it in
  text, so the insert fails. Agent output can carry one (a tool printing a
  binary file).

Either one used to fail the insert, losing the message or ending the request
as a 500 that clients retry.
"""

import re
from typing import Annotated

from pydantic import BeforeValidator

_UNSTORABLE = re.compile("[\x00\ud800-\udfff]")

REPLACEMENT_CHARACTER = "�"


def replace_unstorable(text: str) -> str:
    """Swap each lone surrogate and each NUL for U+FFFD.

    U+FFFD is what a UTF-8 decoder shows for a byte it can't read. One
    character replaces one, so length limits hold as sent.
    """
    return _UNSTORABLE.sub(REPLACEMENT_CHARACTER, text)


def _replace_before_validation(value: object) -> object:
    if isinstance(value, str):
        return replace_unstorable(value)
    return value


# Free text a person or an agent writes for the database to keep: messages,
# task titles, descriptions and comments. Replaced before the field's own
# checks run, so a length limit never refuses it as invalid Unicode.
StoredText = Annotated[str, BeforeValidator(_replace_before_validation)]
