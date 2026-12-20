"""A session archiving itself, at the end of the agent's turn.

Archiving a session stops the wrapper running it. When the agent archives its
own session (``vicoa session archive "$VICOA_AGENT_INSTANCE_ID"``), that stop
lands mid-turn and the agent's last reply is lost. So the archive waits for the
turn to end:

1. The wrapper stamps ``instance_metadata.self_archive`` once it is running, to
   say how it handles this. ``"after_turn"``: it archives the session when the
   turn ends.
2. The CLI, called with the session's own id, sets
   ``instance_metadata.archive_after_turn = true`` instead of archiving. It
   refuses when the wrapper stamped nothing, which an older wrapper doesn't,
   so the request never sits unanswered.
3. The servers drop the flag when a user message arrives: the person is back,
   or more work is queued behind the turn.
4. When a turn completes, a wrapper that saw the flag sends
   ``PUT /agent-instances/{id}/status`` with ``{"status": "COMPLETED",
   ARCHIVE_IF_REQUESTED_PARAM: true}``. The server archives only if the flag is
   still set, and answers with the session's status either way.

An older server ignores the extra field in step 4 and archives at once, which
is what the flag asked for.
"""

ARCHIVE_AFTER_TURN = "archive_after_turn"

SELF_ARCHIVE = "self_archive"
SELF_ARCHIVE_AFTER_TURN = "after_turn"

ARCHIVE_IF_REQUESTED_PARAM = "if_archive_requested"
