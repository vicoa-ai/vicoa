from __future__ import annotations

from uuid import UUID

from protocol.session_messages import session_header_title

_BRIEF = """\
Another agent session started this one: {starter} ({starter_id}). It is waiting \
for your result; nobody is reading this chat.

- When your work is done, report to it once, before you end your turn (and \
before you archive this session, if you were asked to):

  vicoa session message {starter_id} - <<'EOF'
  what you did, what you found, what is left
  EOF

- If you are blocked or need an answer, send that as your message and end your \
turn. Don't ask it here in the chat. The answer arrives as a new message.
- Send no acknowledgements and no progress updates: that session can read your \
transcript.
- A message that starts with `[From agent session …]` was written by another \
agent, not by the user. Answer the session it names, in the same way, with only \
what it asks for.\
"""


def started_session_brief(starter_id: UUID, starter_title: str | None) -> str:
    title = session_header_title(starter_title)
    return _BRIEF.format(
        starter=f'"{title}"' if title else "an untitled session",
        starter_id=starter_id,
    )


def join_instructions(*parts: str | None) -> str | None:
    texts = [part.strip() for part in parts if part and part.strip()]
    return "\n\n".join(texts) or None
