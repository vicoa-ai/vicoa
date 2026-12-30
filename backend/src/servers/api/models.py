"""Pydantic models for FastAPI request/response schemas."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator

from protocol.session_messages import SESSION_EVENTS
from shared.stored_text import StoredText

from servers.shared.models import (
    BaseEndSessionRequest,
    BaseEndSessionResponse,
)


class MarkMessageConsumedRequest(BaseModel):
    """Optional body for `PATCH /messages/{id}/consumed`.

    `steered` records that the wrapper delivered the message into the
    agent's running turn (a user Steer request) instead of as its own turn.
    """

    steered: bool = False


class RequestUserInputRequest(BaseModel):
    """Optional body for `PATCH /messages/{id}/request-input`.

    `turn_end` marks the end of a turn that completed normally
    (`protocol/self_archive.py`).
    """

    turn_end: bool = False


class RegisterMachineRequest(BaseModel):
    machine_id: str | None = Field(
        default=None,
        description="Existing machine id to reuse. If omitted a new machine will be created.",
    )
    hardware_id: str | None = Field(
        default=None,
        description=(
            "Stable per-host token (hashed hardware id). When present the "
            "server dedups on (user_id, hardware_id) so re-auth / key rotation "
            "resolves to the same machine regardless of the supplied machine_id."
        ),
    )
    hostname: str = Field(..., description="Reported hostname of the machine")
    platform: str | None = Field(
        default=None, description="OS/platform string reported by the CLI"
    )
    home_dir: str | None = Field(
        default=None, description="Home directory of the user running the daemon"
    )
    display_name: str | None = Field(
        default=None,
        description="Optional user friendly name supplied by the CLI",
    )
    metadata: dict | None = Field(
        default=None,
        description="Additional metadata about the machine (cwd, versions, etc)",
    )


class RegisterMachineResponse(BaseModel):
    machine_id: str = Field(..., description="Identifier of the registered machine")
    display_name: str | None = Field(
        default=None, description="User friendly name stored for the machine"
    )
    hostname: str | None = Field(default=None, description="Reported hostname")
    platform: str | None = Field(default=None, description="Reported platform")
    home_dir: str | None = Field(default=None, description="Reported home directory")
    last_heartbeat_at: datetime | None = Field(
        default=None, description="Timestamp of the last heartbeat"
    )
    metadata: dict | None = Field(
        default=None, description="Metadata stored on the machine record"
    )
    next_interval_seconds: int | None = Field(
        default=None,
        description=(
            "Heartbeat cadence the server asks the daemon to use next; set on "
            "the heartbeat endpoint only. A daemon whose WebSocket the server "
            "can see is told to tick rarely (the socket is the liveness "
            "signal). Older daemons ignore it."
        ),
    )


class HeartbeatMachineRequest(BaseModel):
    metadata: dict | None = Field(
        default=None, description="Optional metadata updates provided with heartbeat"
    )


class UpdateMachineRecentDirectoryRequest(BaseModel):
    cwd: str = Field(..., description="Directory to add to the machine recent history")
    cli_version: str | None = Field(
        default=None, description="CLI version associated with this directory update"
    )
    python_version: str | None = Field(
        default=None, description="Python version associated with this directory update"
    )


class AgentModelEntry(BaseModel):
    """One model (or mode) a machine reports. Fields past ``id``/``label`` are
    described in ``protocol/agent_models.py``; the servers process re-checks
    every value against that contract before storing it."""

    id: str = Field(..., min_length=1, max_length=256)
    label: str | None = Field(default=None, max_length=256)
    efforts: list[str] | None = Field(default=None, max_length=16)
    default_effort: str | None = Field(default=None, max_length=32)
    is_default: bool | None = None
    more: bool | None = None
    hidden: bool | None = None
    family: str | None = Field(default=None, max_length=256)
    family_label: str | None = Field(default=None, max_length=256)
    effort: str | None = Field(default=None, max_length=32)


class AgentModelsProbe(BaseModel):
    """Where a daemon's list came from. Present only when the daemon asked the
    agent CLI itself; it makes the list the row's authority."""

    source: str = Field(..., max_length=32)
    fingerprint: str | None = Field(default=None, max_length=64)
    probed_at: str | None = Field(default=None, max_length=64)


class PutMachineAgentModelsRequest(BaseModel):
    """Body of the agent-facing ``PUT /machines/{id}/agent-models/{agent}``:
    what a daemon learned from the agent itself, through a ``provider-probe``
    (an ACP ``session/new``) or a model listing (``refresh-agent-models``).
    Same write-on-change upsert as the session PATCH's ``available_models``;
    ``modes`` is optional and merge-only (absent keeps the row's current)."""

    # Generous: OpenCode lists every model of every provider it's set up with.
    models: list[AgentModelEntry] = Field(..., min_length=1, max_length=2000)
    modes: list[AgentModelEntry] | None = Field(default=None, max_length=100)
    probe: AgentModelsProbe | None = None


class MachineAgentModelsListResponse(BaseModel):
    """A machine's cached model (and mode) lists per agent, as the CLI reads
    them (``vicoa session start --list-models`` and its effort check)."""

    agent_models: dict[str, list[AgentModelEntry]] = Field(default_factory=dict)
    agent_modes: dict[str, list[AgentModelEntry]] = Field(default_factory=dict)


class PutMachineAgentModelsResponse(BaseModel):
    agent_type: str
    updated: bool = Field(
        ..., description="False when the cached lists were already identical"
    )


class MachineSummary(BaseModel):
    machine_id: str = Field(..., description="Identifier of the machine")
    display_name: str | None = Field(default=None, description="Display name if set")
    hostname: str | None = Field(default=None, description="Hostname reported")
    platform: str | None = Field(default=None, description="Platform reported")
    home_dir: str | None = Field(default=None, description="Home directory reported")
    last_heartbeat_at: datetime | None = Field(
        default=None, description="Timestamp of the most recent heartbeat"
    )
    metadata: dict | None = Field(
        default=None, description="Stored metadata for the machine"
    )
    recent_directories: list[str] = Field(
        default_factory=list,
        description="Recently used directories reported for this machine",
    )


class MachineListResponse(BaseModel):
    machines: list[MachineSummary] = Field(
        default_factory=list, description="List of machines registered for the user"
    )


class SpawnSessionRequest(BaseModel):
    directory: str = Field(..., description="Directory the session should start in")
    agent: str | None = Field(
        default="claude",
        description="Agent flavor to start: 'claude', 'codex', or 'opencode'",
    )
    prompt: str | None = Field(
        default=None,
        description="Optional initial prompt to POST as the first user "
        "message. Empty/missing starts the session blank — the runner "
        "parks waiting for user input.",
    )
    metadata: dict | None = Field(
        default=None,
        description="Additional metadata (e.g. UI request id) to attach to the request",
    )
    agent_profile_id: UUID | None = Field(
        default=None,
        description=(
            "Agent profile to start the session from (`vicoa session start "
            "--agent-profile`). Recorded on the instance, and the source of the "
            "session's system_prompt, which is resolved server-side and never "
            "taken from `metadata`."
        ),
    )
    started_by_session_id: UUID | None = Field(
        default=None,
        description=(
            "The caller's own session that starts this one. The new session is "
            "told to report back to it, and counts towards the number of "
            "sessions its run may have running at once."
        ),
    )

    @field_validator("agent", mode="before")
    @classmethod
    def normalize_agent(cls, value: str | None) -> str:
        if value is None:
            return "claude"

        normalized = str(value).strip().lower()

        # Catalog ids (claude/codex/opencode plus the generic ACP agents) are
        # always valid, and "claude code" stays as a legacy alias.
        from shared.agent_catalog import AGENT_CATALOG

        known = {agent["id"] for agent in AGENT_CATALOG["agents"]}
        if normalized in known:
            return normalized
        if normalized == "claude code":
            return "claude"

        # Anything else is checked for *shape* only. A user-defined provider
        # lives in that user's ~/.vicoa/config.json on their own machine, so the
        # backend cannot hold a list of them — and the daemon is the real
        # authority regardless: it refuses an id it does not recognise, with the
        # list it does. Clients pick from the machine row's `available_agents`,
        # which the daemon publishes including custom providers. Rejecting
        # unknown ids here would only mean a custom agent 422s before the
        # machine that owns it ever sees the request.
        from protocol.provider_overrides import is_valid_provider_id

        if is_valid_provider_id(normalized):
            return normalized
        raise ValueError(
            "agent must be a catalog id "
            f"({', '.join(sorted(known))}) or a lowercase provider slug"
        )


class SpawnSessionResponse(BaseModel):
    request_id: str = Field(..., description="Identifier for the spawn request")
    agent_instance_id: str = Field(
        ..., description="Pre-allocated agent instance identifier"
    )
    started_by_session_id: str | None = Field(
        default=None, description="The session it reports back to, when given."
    )


class NextSpawnRequestResponse(BaseModel):
    request_id: str = Field(..., description="Identifier for the spawn request")
    directory: str = Field(..., description="Directory to start the session in")
    agent: str = Field(..., description="Agent flavor requested")
    agent_instance_id: str | None = Field(
        default=None,
        description="Agent instance identifier reserved for this spawn request",
    )
    metadata: dict | None = Field(
        default=None, description="Metadata that accompanied the spawn request"
    )
    requested_at: datetime = Field(
        ..., description="Timestamp when the request was created"
    )


class UpdateSpawnRequestRequest(BaseModel):
    status: Literal["started", "success", "error"] = Field(
        ..., description="Outcome of processing the request"
    )
    agent_instance_id: str | None = Field(
        default=None, description="Agent instance id created for successful spawns"
    )
    message: str | None = Field(
        default=None,
        description="Optional status message or error description",
    )


# Request models
class RegisterAgentInstanceRequest(BaseModel):
    """Request model for registering an agent instance."""

    agent_type: str = Field(
        ..., description="Name of the agent type to associate the instance with"
    )
    agent_instance_id: str | None = Field(
        default=None,
        description="Optional existing instance id to reuse for reconnect scenarios",
    )
    name: str | None = Field(default=None, description="Friendly name for the instance")
    project: str | None = Field(
        default=None,
        description="Project directory path or git repository URL",
    )
    home_dir: str | None = Field(
        default=None,
        description="Home directory path for expanding tilde (~) in project paths",
    )
    transport: str | None = Field(
        default=None, description="Transport mode for the instance (e.g. 'ws')"
    )
    source: str | None = Field(
        default=None,
        description="How the instance was launched: 'daemon' (RPC spawn) or 'tui'",
    )
    worktree_name: str | None = Field(
        default=None,
        description=(
            "Linked git worktree this session runs in, probed by the SDK from "
            "the session's cwd. Null for a repo's main checkout and for "
            "non-git dirs. Stored on instance_metadata and surfaced as a "
            "top-level response field, like `source`."
        ),
    )
    machine_id: str | None = Field(
        default=None,
        description=(
            "Id of the machine this session runs on, read from the daemon "
            "state file by the wrapper/SDK (machine-management D8). Validated "
            "and ownership-scoped server-side; an unknown or foreign id is "
            "silently dropped to null, never an error."
        ),
    )
    repo_root: str | None = Field(
        default=None,
        description=(
            "Absolute top-level path of the session's git repository — the "
            "MAIN worktree's root, even when the session runs in a linked "
            "worktree (whose checkout lives outside the repo). Lets the server "
            "attribute a worktree session to the same project as its main "
            "checkout. Probed by the SDK from the session's cwd; null for "
            "non-git dirs. Stored on instance_metadata, like worktree_name."
        ),
    )
    git_remote_url: str | None = Field(
        default=None,
        description=(
            "Canonical origin remote URL of the session's repo, for "
            "cross-machine project matching. Probed by the SDK; null when the "
            "repo has no origin remote or is not a git dir."
        ),
    )
    session_config: dict | None = Field(
        default=None,
        description=(
            "Spawn-time user-visible config (agent, model, effort, "
            "permission/opencode mode). Mirrors SessionConfig.toJson() on "
            "mobile. Absent field = preserve any pre-staged value on the row; "
            "explicit null = wrapper knows but is empty. See "
            "plans/session-config-storage.md §3.4."
        ),
    )
    task_id: str | None = Field(
        default=None,
        description=(
            "Link this session to a task at spawn time (full UUID). The task "
            "must belong to the caller. The linked task's status is then driven "
            "from the run's status by the shared before_flush sync "
            "(ACTIVE→in_progress, COMPLETED→done, REVIEWED→in_review)."
        ),
    )


class CreateMessageRequest(BaseModel):
    """Request model for creating a new message."""

    agent_instance_id: str = Field(
        ...,
        description="Existing agent instance ID. Creates a new agent instance if ID doesn't exist.",
    )
    agent_type: str | None = Field(
        None, description="Type of agent (e.g., 'claude_code', 'cursor')"
    )
    content: StoredText = Field(
        ..., description="Message content (step description or question text)"
    )
    requires_user_input: bool = Field(
        False, description="Whether this message requires user input (is a question)"
    )
    send_email: bool | None = Field(
        None,
        description="Whether to send email notification (overrides user preference)",
    )
    send_sms: bool | None = Field(
        None, description="Whether to send SMS notification (overrides user preference)"
    )
    send_push: bool | None = Field(
        None,
        description="Whether to send push notification (overrides user preference)",
    )
    git_diff: str | None = Field(
        None,
        description=(
            "Git diff content to store with the instance. "
            "Base64-encoded values are automatically detected and decoded."
        ),
    )
    message_id: UUID | None = Field(
        None,
        description=(
            "Id to store the message under, chosen by the sender. A message "
            "already stored under it in this session is not stored, broadcast "
            "or notified again, and `queued_user_messages` comes back empty."
        ),
    )
    message_metadata: dict | None = Field(
        None,
        description="Optional metadata to store with the message",
    )


class CreateUserMessageRequest(BaseModel):
    """Request model for creating a user message."""

    agent_instance_id: str = Field(
        ..., description="Agent instance ID to send the message to"
    )
    content: StoredText = Field(..., description="Message content")
    mark_as_read: bool = Field(
        True,
        description="Whether to mark this message as read (update last_read_message_id)",
    )


class SessionMessageRequest(BaseModel):
    """A message one of the caller's sessions sends to another."""

    from_session_id: UUID
    content: StoredText = Field(..., min_length=1)
    event_key: str | None = Field(
        default=None,
        max_length=300,
        description="Names this delivery: a repeat with the same key is dropped.",
    )
    session_event: str | None = Field(
        default=None,
        description="One of protocol.session_messages.SESSION_EVENTS.",
    )
    event_detail: StoredText | None = Field(
        default=None,
        description=(
            "What a person needs of the event: the reply, the question, the reason."
        ),
    )
    answers: UUID | None = Field(
        default=None,
        description=(
            "The open prompt this replies to. `content` is then stored as it "
            "is, so it must be one of the prompt's options, or free text where "
            "the prompt takes it."
        ),
    )

    @field_validator("content")
    @classmethod
    def _not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("content is empty")
        return value

    @field_validator("session_event")
    @classmethod
    def _known_event(cls, value: str | None) -> str | None:
        if value is not None and value not in SESSION_EVENTS:
            raise ValueError("unknown session_event")
        return value


class SessionMessageResponse(BaseModel):
    message_id: str
    status: Literal["delivered", "resumed", "stored", "duplicate"] = Field(
        ...,
        description=(
            "`delivered`: the running agent has it, or gets it after its "
            "current turn. `resumed`: the agent was stopped and is starting. "
            "`stored`: nothing reads it for now, `detail` says why. "
            "`duplicate`: `event_key` was already there."
        ),
    )
    detail: str | None = None
    open_prompt_id: str | None = Field(
        default=None,
        description=(
            "Set when the session waits on a prompt that this message doesn't "
            "answer. The agent reads it only after the prompt is answered; "
            "send that answer with `answers`."
        ),
    )


class UpdateAgentInstanceRequest(BaseModel):
    """Request model for partial updates to an agent instance.

    All fields are optional; only the fields present in the request body are
    written, others are left untouched. Used by the rename flow (name) and by
    the Claude TUI wrapper's JSONLMonitor (session_config) — see
    plans/session-config-storage.md §3.3 (Post-init PATCH).
    """

    name: str | None = Field(
        default=None, description="Updated name for the agent instance"
    )
    session_config: dict | None = Field(
        default=None,
        description=(
            "Partial session_config merge. Keys present in this dict overwrite "
            "the corresponding keys on the row; other keys are preserved. Use "
            "an empty dict for a no-op. Absent field = preserve the entire "
            "existing session_config."
        ),
    )
    instance_metadata: dict | None = Field(
        default=None,
        description=(
            "Partial instance_metadata merge, same semantics as session_config. "
            "Carries the live `usage` blob (context window + rate limits) stamped "
            "by the headless runners. Absent field = preserve existing metadata."
        ),
    )
    task_id: str | None = Field(
        default=None,
        description=(
            "Link (or, with an explicit null, unlink) this session's task. "
            "Field-present semantics: absent = leave the link unchanged, null = "
            "unlink, a UUID = link. The task must belong to the caller. Linking "
            "drives the task's status from the run's status via the shared "
            "before_flush sync, so linking an already-running session flips its "
            "task to in_progress."
        ),
    )
    project: str | None = Field(
        default=None,
        description=(
            "Move the session to another checkout of its repo — the folder it "
            "is filed under in the sidebar (`vicoa session update --worktree`). "
            "Home-collapsed path on the session's machine, like the value "
            "registered at launch. The running agent's real cwd does not "
            "change; a later resume relaunches here. Absent = leave the folder "
            "alone; null/empty is rejected."
        ),
    )
    worktree_name: str | None = Field(
        default=None,
        description=(
            "Only alongside `project`: the linked worktree `project` sits in, "
            "or an explicit null when it is the repo's main checkout. Absent = "
            "leave the stored name alone."
        ),
    )
    repo_root: str | None = Field(
        default=None,
        description=(
            "Only alongside `project`: the repo's main-checkout root, as "
            "registered at launch. Absent = leave the stored root alone."
        ),
    )
    project_id: str | None = Field(
        default=None,
        description=(
            "File the session under another project (`vicoa session update "
            "--project`). Field-present semantics, like `task_id`: absent = "
            "leave it, null = No project, a UUID = that project. Must be one "
            "of the caller's own personal projects. Only the filing changes; "
            "the folder and the running agent stay where they are."
        ),
    )


class EndSessionRequest(BaseEndSessionRequest):
    """FastAPI-specific request model for ending a session."""

    pass


# Response models
class RegisterAgentInstanceResponse(BaseModel):
    """Response payload for registering an agent instance."""

    agent_instance_id: str = Field(..., description="Identifier of the agent instance")
    agent_type_id: str | None = Field(
        default=None, description="Database identifier of the agent type"
    )
    agent_type_name: str | None = Field(
        default=None, description="Human-readable agent type name"
    )
    status: str = Field(..., description="Current status of the agent instance")
    name: str | None = Field(
        default=None, description="Friendly name stored on the instance"
    )
    instance_metadata: dict | None = Field(
        default=None, description="Arbitrary metadata associated with the instance"
    )
    project: str | None = Field(
        default=None, description="Project directory path or git repository URL"
    )
    home_dir: str | None = Field(
        default=None,
        description="Home directory path for expanding tilde (~) in project paths",
    )
    machine_id: str | None = Field(
        default=None,
        description="Id of the machine this session runs on, if linked (D14)",
    )
    project_id: str | None = Field(
        default=None,
        description=(
            "Formal projects-entity id, auto-matched from the working directory "
            "(and repo root/remote for worktrees); null when no project is set "
            "up for that checkout"
        ),
    )
    session_config: dict | None = Field(
        default=None,
        description="Spawn-time user-visible config persisted on the row",
    )
    agent_profile_id: str | None = Field(
        default=None, description="Id of the saved agent this session runs as, if any"
    )


class MessageResponse(BaseModel):
    """Response model for individual messages."""

    id: str = Field(..., description="Message ID")
    content: str = Field(..., description="Message content")
    sender_type: str = Field(..., description="Sender type: 'agent' or 'user'")
    created_at: str = Field(..., description="ISO timestamp when message was created")
    requires_user_input: bool = Field(
        ..., description="Whether this message requires user input"
    )
    message_metadata: dict | None = Field(
        default=None,
        description="Structured metadata (e.g. image attachments) stamped on the message",
    )


class CreateMessageResponse(BaseModel):
    """Response model for create message endpoint."""

    success: bool = Field(
        ..., description="Whether the message was created successfully"
    )
    agent_instance_id: str = Field(
        ..., description="Agent instance ID (new or existing)"
    )
    message_id: str = Field(..., description="ID of the message that was created")
    queued_user_messages: list[MessageResponse] = Field(
        default_factory=list,
        description="List of queued user messages with full metadata",
    )


class CreateUserMessageResponse(BaseModel):
    """Response model for create user message endpoint."""

    success: bool = Field(
        ..., description="Whether the message was created successfully"
    )
    message_id: str = Field(..., description="ID of the created message")
    marked_as_read: bool = Field(
        ..., description="Whether the message was marked as read"
    )


class GetMessagesResponse(BaseModel):
    """Response model for get messages endpoint."""

    agent_instance_id: str = Field(..., description="Agent instance ID")
    messages: list[MessageResponse] = Field(
        default_factory=list, description="List of messages"
    )
    status: str = Field(
        "ok",
        description="Status: 'ok' if messages retrieved, 'stale' if last_read_message_id is outdated",
    )


class EndSessionResponse(BaseEndSessionResponse):
    """FastAPI-specific response model for end session endpoint."""

    pass


class VerifyAuthResponse(BaseModel):
    """Response model for auth verification endpoint."""

    success: bool = Field(..., description="Whether authentication was successful")
    user_id: str = Field(..., description="Authenticated user's ID")
    email: str = Field(..., description="User's email address")
    display_name: str | None = Field(None, description="User's display name")
    message: str = Field(..., description="Success or error message")


class SyncCommandsRequest(BaseModel):
    """Request model for syncing slash commands from CLI."""

    agent_type: Literal["claude", "codex", "opencode"] = Field(
        ..., description="Agent type: 'claude', 'codex', or 'opencode'"
    )
    commands: dict[str, dict[str, str]] = Field(
        ...,
        description=(
            "Commands dict: {name: {description: ..., kind: 'command'|'skill', "
            "insert?: ...}}. kind/insert are optional for old CLIs."
        ),
    )


class SyncCommandsResponse(BaseModel):
    """Response model for sync commands endpoint."""

    success: bool = Field(..., description="Whether the sync was successful")
    synced_count: int = Field(..., description="Number of commands synced")
    agent_type: str = Field(..., description="Agent type that was synced")


class SyncFilesRequest(BaseModel):
    """Request model for syncing project files from CLI."""

    project_path: str = Field(..., description="Absolute path to the project directory")
    files: list[str] = Field(
        ...,
        description="List of relative file paths from project_path",
    )


class SyncFilesResponse(BaseModel):
    """Response model for sync files endpoint."""

    success: bool = Field(..., description="Whether the sync was successful")
    synced_count: int = Field(..., description="Number of files synced")
    project_path: str = Field(..., description="Project path that was synced")


class MachineRpcRequest(BaseModel):
    """Request body for the POST /machines/{id}/rpc RPC fallback (§2.8)."""

    method: str = Field(..., description="RPC method to invoke on the daemon")
    params: dict = Field(default_factory=dict, description="Method parameters")
