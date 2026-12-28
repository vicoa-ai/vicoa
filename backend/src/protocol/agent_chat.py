"""What Vicoa itself writes into an agent's sessions, as message metadata.

Each is an ordinary agent message whose text says the same in words, for
clients that don't know the key.
"""

from typing import Final

#: The agent changed its memory: ``{action, line, revision, agent_profile_id}``.
#: ``action`` is one of ``remember``, ``forget`` and ``edit``; an edit rewrote
#: the document and has no ``line``.
AGENT_MEMORY: Final = "agent_memory"

#: The same for its instructions, with the same fields.
AGENT_INSTRUCTIONS: Final = "agent_instructions"

#: Set in either once the person took that change back.
CHANGE_UNDONE: Final = "undone"

#: Set on a person's message when the agent's instructions have changed since it
#: was last told them: the runner fetches them and passes them on with it.
NEW_INSTRUCTIONS: Final = "new_instructions"

#: Set on a person's message when the agent's memory was changed from elsewhere:
#: the version it knows. The runner fetches what changed since and passes it on.
#: Not set beside ``NEW_INSTRUCTIONS``, which brings the whole memory again.
NEW_MEMORY_SINCE: Final = "new_memory_since"

#: A scheduled run posted its result into the agent's chat:
#: ``{session_id, title, automation_id}``. The text is the result.
AGENT_REPORT: Final = "agent_report"

#: The agent started afresh in its chat; what it kept:
#: ``{memory_lines, messages, sessions: [{id, title, waiting}]}``.
STARTED_FRESH: Final = "started_fresh"

#: ``spawn-session`` parameter: open this agent's chat, which picks the folder
#: and the title itself.
AGENT_CHAT_PARAM: Final = "agent_chat"

#: ``spawn-session`` parameter: this is a run of an automation, started by hand.
AUTOMATION_RUN_PARAM: Final = "automation_run"

#: ``spawn-session`` ``resume`` key: stop the agent if it is running and launch
#: it without its earlier conversation.
FRESH_PARAM: Final = "fresh"

#: Daemon capability for ``FRESH_PARAM``. Without it a running agent is left as
#: it is.
START_FRESH_CAPABILITY: Final = "start-fresh"

#: Where every agent has a folder of its own, on whichever computer it runs. Its
#: chat runs there, which goes on for good; nothing in it is a project.
AGENT_HOMES: Final = "~/vicoa/agents"
