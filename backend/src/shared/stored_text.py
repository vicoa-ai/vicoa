"""Request fields whose text is made storable (`protocol.storable_text`) before
it reaches the database.
"""

from typing import Annotated

from pydantic import BeforeValidator

from protocol.storable_text import replace_unstorable


def _replace_before_validation(value: object) -> object:
    if isinstance(value, str):
        return replace_unstorable(value)
    return value


# Free text a person or an agent writes for the database to keep: messages,
# task titles, descriptions and comments. Replaced before the field's own
# checks run, so a length limit never refuses it as invalid Unicode.
StoredText = Annotated[str, BeforeValidator(_replace_before_validation)]
