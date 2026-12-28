"""Handing a session over to another agent, between two turns.

A user message can ask for another agent (``protocol/run_with.py``). When its turn
comes, the session's runner doesn't take it: it asks the server to switch
(``POST /agent-instances/{id}/switch-agent``) and keeps asking until it hears how
that went. The server has the machine launch the other agent's runner
(``TAKE_OVER_METHOD``), with a one-time token in ``TAKE_OVER_TOKEN_ENV``. Once its
engine is up, that runner takes the session over with the token
(``POST /agent-instances/{id}/take-over``) and answers the message; until then the
first runner is still there, so an agent that can't start costs nothing.
"""

from typing import Final, Literal

TAKE_OVER_METHOD: Final = "take-over-session"
TAKE_OVER_TOKEN_ENV: Final = "VICOA_TAKE_OVER_TOKEN"

#: How long the machine waits for the new runner to take over.
TAKE_OVER_WAIT_SECONDS: Final = 100.0
#: The RPC around it: the launch itself comes before the wait.
TAKE_OVER_RPC_TIMEOUT_SECONDS: Final = 120.0
#: After this the switch has failed, whoever was carrying it.
SWITCH_LIMIT_SECONDS: Final = 150.0

#: ``instance_metadata`` keys, written by the server.
SWITCH_KEY: Final = "agent_switch"
AGENTS_BEFORE_KEY: Final = "agents_before"

SwitchState = Literal["starting", "done", "failed"]
