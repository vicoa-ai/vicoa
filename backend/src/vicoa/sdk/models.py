"""Data models for the Vicoa SDK."""

from typing import Any, List, Mapping
from dataclasses import dataclass, fields


@dataclass
class LogStepResponse:
    """Response from logging a step."""

    success: bool
    agent_instance_id: str
    step_number: int
    user_feedback: List[str]


@dataclass
class EndSessionResponse:
    """Response from ending a session."""

    success: bool
    agent_instance_id: str
    final_status: str


@dataclass
class CreateMessageResponse:
    """Response from creating a message."""

    success: bool
    agent_instance_id: str
    message_id: str
    queued_user_messages: List[str]


@dataclass
class RegisterAgentInstanceResponse:
    """Response payload from registering an agent instance."""

    agent_instance_id: str
    agent_type_id: str | None
    agent_type_name: str | None
    status: str
    name: str | None
    instance_metadata: dict | None = None
    project: str | None = None


@dataclass
class Message:
    """A message in the conversation."""

    id: str
    content: str
    sender_type: str  # 'agent' or 'user'
    created_at: str
    requires_user_input: bool
    message_metadata: dict | None = None

    @classmethod
    def from_api(cls, row: Mapping[str, Any]) -> "Message":
        """Build from an API message row, dropping keys this SDK doesn't know:
        a released CLI keeps talking to newer servers."""
        known = {f.name for f in fields(cls)}
        return cls(**{key: value for key, value in row.items() if key in known})


@dataclass
class PendingMessagesResponse:
    """Response from getting pending messages."""

    agent_instance_id: str
    messages: List[Message]
    status: str  # 'ok' or 'stale'
