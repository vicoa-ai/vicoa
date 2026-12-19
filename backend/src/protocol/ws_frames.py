"""A frame as the text of a WebSocket message.

A text message must be valid UTF-8 (RFC 6455 section 5.6), and a Python `str`
can hold a UTF-16 surrogate, which UTF-8 can't encode: a `surrogateescape`
decode makes one (a file name on Linux that isn't UTF-8), and JSON can carry
one escaped (`"\\udc80"`).
"""

import json
import logging
import re
from typing import Any

logger = logging.getLogger(__name__)

_SURROGATE = re.compile("[\ud800-\udfff]")

REPLACEMENT_CHARACTER = "\ufffd"


def frame_text(frame: Any) -> str | None:
    """`frame` as JSON text that encodes as UTF-8, or None to drop it.

    Serialized as Starlette's `send_json` does. Surrogates are replaced in the
    text, not in `frame`: one broadcast frame object goes to every connection
    in its rooms.
    """
    try:
        text = json.dumps(frame, separators=(",", ":"), ensure_ascii=False)
    except (TypeError, ValueError) as exc:
        frame_type = frame.get("type") if isinstance(frame, dict) else None
        logger.warning("dropping a %r frame JSON can't serialize: %s", frame_type, exc)
        return None
    if text.isascii():
        return text
    return _SURROGATE.sub(REPLACEMENT_CHARACTER, text)
