"""A session archiving itself, at the end of the agent's turn.

Archiving a session stops the wrapper running it. When the agent archives its
own session (``vicoa session archive "$VICOA_AGENT_INSTANCE_ID"``), that stop
would land mid-turn and lose the agent's last reply. So the archive waits for
the turn to end, and the server decides when that is:

1. The wrapper's heartbeat stamps ``instance_metadata.self_archive =
   "after_turn"``: this wrapper marks the end of each turn (step 4).
2. The CLI, called with the session's own id, sends ``POST
   /agent-instances/{id}/archive-after-turn``, which sets
   ``instance_metadata.archive_after_turn``. It refuses when the wrapper
   stamped nothing, since an older wrapper never marks a turn's end, and it
   reads a 404 as a server too old to know the endpoint.
3. The servers drop the flag when a user message arrives: the person is back,
   or more work is queued behind the turn.
4. At the end of a turn that completed normally, the wrapper's usual
   AWAITING_INPUT write carries ``TURN_END_PARAM: true``, on ``PUT
   /agent-instances/{id}/status`` or ``PATCH /messages/{id}/request-input``.
   With the flag set, the server archives the session instead, and the wrapper
   stops as it does for any archive. A write marked this way never re-opens an
   archived session. ``instance_metadata.self_archived`` then tells it from one
   a person archived, until the next user message.

An older server ignores ``TURN_END_PARAM``, so a newer wrapper settles as usual.
"""

ARCHIVE_AFTER_TURN = "archive_after_turn"
SELF_ARCHIVED = "self_archived"

SELF_ARCHIVE = "self_archive"
SELF_ARCHIVE_AFTER_TURN = "after_turn"

TURN_END_PARAM = "turn_end"
