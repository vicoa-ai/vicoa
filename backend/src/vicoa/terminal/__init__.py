"""Vicoa-owned terminal primitives.

``PTYManager`` moved here from the Claude wrapper (file move, byte-identical
behavior — the old path re-exports it). ``TerminalService`` hosts
renderer-driven PTY sessions for the terminal tabs, normally inside the pty host
(``vicoa.terminal.host``).
"""

from .pty_manager import PTYManager
from .service import TerminalService

__all__ = ["PTYManager", "TerminalService"]
