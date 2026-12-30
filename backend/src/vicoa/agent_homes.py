"""The folders Vicoa gives saved agents on this computer, one each.

An agent's chat with its user runs there and goes on for a long time, so it is
kept smaller than a session about one piece of work.
"""

import os

from protocol.agent_chat import AGENT_HOMES

#: Tokens of context at which an agent's chat is compacted. Claude Code takes
#: no less.
CHAT_COMPACTS_AT = 100_000


def in_agent_home(path: str | None) -> bool:
    if not path:
        return False
    homes = os.path.realpath(os.path.expanduser(AGENT_HOMES))
    folder = os.path.realpath(os.path.expanduser(path))
    return folder.startswith(homes + os.sep)
