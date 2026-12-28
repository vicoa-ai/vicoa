"""``ask-agent``: a question the server has a coding agent on a computer answer.

Params ``{agent, model, prompt}``; the answer is ``{text}``, or ``{error}`` with
``error_code`` ``"busy"`` while the computer is on another question.
"""

ASK_METHOD = "ask-agent"

#: What the agent may take. The caller waits a little longer.
TIMEOUT_SECONDS = 240.0

BUSY = "busy"
