"""What passes between a session, the sessions it starts, and the server."""

from typing import Final

#: ``instance_metadata`` key: id of the session that started this one. Written
#: once, when the session is created.
STARTED_BY_SESSION_ID: Final = "started_by_session_id"

#: ``instance_metadata`` key: id of the message the agent is waiting on.
OPEN_PROMPT: Final = "open_prompt"

#: ``instance_metadata`` key: why a session never came up.
START_ERROR: Final = "start_error"

#: Spawn metadata key: ``{"new": true, "name": <branch>?}`` asks the daemon for
#: a new git worktree, like the ``worktree`` param of the ``spawn-session`` RPC.
WORKTREE: Final = "worktree"

#: ``instance_metadata`` key, written at every turn end: another session began
#: the turn and will hear of its end, so the user isn't notified.
QUIET_TURN_END: Final = "quiet_turn_end"

#: ``instance_metadata`` key, written at every turn end: the session still
#: expects to hear from one it started, so its own work isn't finished.
WAITING_ON_SESSIONS: Final = "waiting_on_sessions"

#: ``instance_metadata`` key, a time: the user stopped the session along with the
#: one that started it, which is owed nothing it asked for before then.
STOPPED_WITH_STARTER_AT: Final = "stopped_with_starter_at"

#: Goes with the ``COMPLETED`` status when somebody archives a session: its
#: started ones are archived too. A runner that exits sends the same status
#: without it.
ARCHIVE_STARTED_PARAM: Final = "archive_started"

#: ``instance_metadata`` key: the session was closed by its runner going away,
#: not by anyone archiving it. Dropped at the next user message.
RUNNER_EXITED: Final = "runner_exited"

#: Capability in a runner's ``hello``: it can tell its own session's frames
#: from those of the sessions it started, so the server may send it both.
WATCH_STARTED_CAPABILITY: Final = "watch-started"

#: ``server_info`` key, for a runner that declared the above: whether its
#: session has started any. A server too old to follow them leaves it out.
HAS_STARTED_SESSIONS: Final = "has_started_sessions"

#: Daemon capability: a queued spawn request may carry ``WORKTREE``. Without it
#: the daemon would drop the key and start in the main checkout.
WORKTREE_REQUEST_CAPABILITY: Final = "worktree-spawn-request"
