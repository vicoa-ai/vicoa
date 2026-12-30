"""What the server, the runners and the clients share about saved agents: message
metadata keys, ``spawn-session`` parameters and the agents' folder.

A message with ``AGENT_MEMORY``, ``AGENT_INSTRUCTIONS`` or ``AGENT_REPORT`` is an
ordinary agent message whose text says the same in words, for clients that don't
know the key.
"""

from typing import Final

#: The agent changed its memory: ``{action, line, revision, agent_profile_id}``.
#: ``action`` is ``remember``, ``forget``, ``edit`` or ``tidy`` (what it learned
#: from going through the chat). ``line`` is null for the last two; ``tidy`` adds
#: the counts ``saved``, ``changed`` and ``removed``.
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

#: Another of the agent's sessions posted its result into the chat:
#: ``{session_id, title, automation_id}``, with ``automation_id`` null when that
#: session is no automation's run. The text is the result.
AGENT_REPORT: Final = "agent_report"

#: ``spawn-session`` parameter: open this agent's chat, which picks the folder
#: and the title itself.
AGENT_CHAT_PARAM: Final = "agent_chat"

#: Beside ``AGENT_CHAT_PARAM``: the session id of the chat to start a new one in
#: place of. Without it, or once another has taken its place, the chat there is
#: opens.
REPLACES_CHAT_PARAM: Final = "replaces_chat"

#: ``spawn-session`` parameter: this is a run of an automation, started by hand.
AUTOMATION_RUN_PARAM: Final = "automation_run"

#: Capability flag of a daemon whose sessions have ``vicoa agent instructions``,
#: ``remember``, ``forget``, ``memory`` and ``report``, and whose ``vicoa session
#: start`` runs on what the session it is run in does.
AGENT_COMMANDS_CAPABILITY: Final = "agent-commands"

#: Where every agent has a folder of its own, on whichever computer it runs. Its
#: chats run there; nothing in it is a project.
AGENT_HOMES: Final = "~/vicoa/agents"
