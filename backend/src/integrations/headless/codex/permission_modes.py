"""What each Codex permission mode sets, and which ones a machine offers.

A setting sent to ``codex app-server`` stays until another replaces it, across
turns and resumes, so every mode states all of them: leaving one out keeps
whatever the last mode set.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping, Optional, Sequence

from protocol.codex_modes import (
    ASK,
    AUTO,
    DEFAULT,
    FULL_ACCESS,
    LABELS,
    READ_ONLY,
    profile_id,
    profile_mode,
)

#: ``approvals_reviewer`` values that mean auto review; the second is its old name.
_AUTO_REVIEWERS = ("auto_review", "guardian_subagent")
_CONFIG_KEYS = (
    "approval_policy",
    "sandbox_mode",
    "sandbox_workspace_write",
    "default_permissions",
)


@dataclass(frozen=True)
class _Preset:
    profile: str
    sandbox: str
    sandbox_policy: Mapping[str, Any]
    approval_policy: str
    reviewer: str


_WORKSPACE_POLICY: Mapping[str, Any] = {
    "type": "workspaceWrite",
    "writableRoots": [],
    "networkAccess": False,
    "excludeTmpdirEnvVar": False,
    "excludeSlashTmp": False,
}

_PRESETS: Mapping[str, _Preset] = {
    ASK: _Preset(
        ":workspace", "workspace-write", _WORKSPACE_POLICY, "on-request", "user"
    ),
    AUTO: _Preset(
        ":workspace", "workspace-write", _WORKSPACE_POLICY, "on-request", "auto_review"
    ),
    FULL_ACCESS: _Preset(
        ":danger-full-access",
        "danger-full-access",
        {"type": "dangerFullAccess"},
        "never",
        "user",
    ),
    READ_ONLY: _Preset(
        ":read-only",
        "read-only",
        {"type": "readOnly", "networkAccess": False},
        "on-request",
        "user",
    ),
}


@dataclass(frozen=True)
class CodexPermissions:
    """The permission modes one Codex offers in one folder."""

    #: ``permissionProfile/list``, or None for a Codex older than 0.133, which
    #: takes a sandbox instead of a profile id.
    profiles: Optional[Sequence[Mapping[str, Any]]]
    config: Mapping[str, Any]
    requirements: Mapping[str, Any]

    @property
    def default_follows_config(self) -> bool:
        return (
            any(self.config.get(key) is not None for key in _CONFIG_KEYS)
            or self.config.get("approvals_reviewer") in _AUTO_REVIEWERS
            or not self._allows(ASK)
        )

    @property
    def entries(self) -> list[dict[str, Any]]:
        """The choices for a picker, in the order of Codex's own menu.

        Empty for a Codex that can't list its profiles: the apps' built-in
        choices stand.
        """
        if self.profiles is None:
            return []
        follows_config = self.default_follows_config
        entries: list[dict[str, Any]] = []
        if follows_config:
            entries.append({"id": DEFAULT, "label": "Custom (config.toml)"})
        for mode in _PRESETS:
            if self._allows(mode):
                mode_id = DEFAULT if mode == ASK and not follows_config else mode
                entries.append({"id": mode_id, "label": LABELS[mode]})
        entries[0]["is_default"] = True
        for profile in self.profiles:
            name = str(profile.get("id") or "")
            if profile_id(profile_mode(name)) and profile.get("allowed") is not False:
                entries.append({"id": profile_mode(name), "label": name})
        return entries

    def label(self, mode: str) -> str:
        offered = next((e["label"] for e in self.entries if e["id"] == mode), None)
        return offered or LABELS.get(mode) or profile_id(mode) or "Default"

    def resolve(self, mode: Optional[str], *, unattended: bool = False) -> str:
        """The mode a session runs in when ``mode`` is asked for.

        One that isn't offered becomes "Ask for approval". An unattended run on
        the default has nobody to ask, so Codex reviews its requests instead.
        """
        mode = mode or DEFAULT
        if mode == DEFAULT and unattended and not self.default_follows_config:
            return AUTO if self._allows(AUTO) else DEFAULT
        if mode == ASK or not self.offers(mode):
            can_ask = self.default_follows_config and self._allows(ASK)
            return ASK if can_ask else DEFAULT
        return mode

    def offers(self, mode: str) -> bool:
        if mode == DEFAULT:
            return True
        if mode in _PRESETS:
            return self._allows(mode)
        return any(entry["id"] == mode for entry in self.entries)

    def follows_config(self, mode: str) -> bool:
        return mode == DEFAULT and self.default_follows_config

    def thread_params(self, mode: str) -> dict[str, Any]:
        """For ``thread/start`` and ``thread/resume``. Empty when the mode
        follows the config: Codex reads it itself for a new thread."""
        return self._params(mode, "sandbox")

    def turn_params(self, mode: str) -> dict[str, Any]:
        """For ``turn/start`` and ``thread/settings/update``."""
        return self._params(mode, "sandboxPolicy")

    def _params(self, mode: str, sandbox_key: str) -> dict[str, Any]:
        if self.follows_config(mode):
            return {}
        custom = profile_id(mode)
        if custom is not None:
            return {
                "permissions": custom,
                "approvalPolicy": self.config.get("approval_policy") or "on-request",
                "approvalsReviewer": self.config.get("approvals_reviewer") or "user",
            }
        preset = _PRESETS[ASK if mode == DEFAULT else mode]
        params: dict[str, Any] = {
            "approvalPolicy": preset.approval_policy,
            "approvalsReviewer": preset.reviewer,
        }
        if self.profiles is not None:
            params["permissions"] = preset.profile
        elif sandbox_key == "sandbox":
            params["sandbox"] = preset.sandbox
        else:
            params["sandboxPolicy"] = dict(preset.sandbox_policy)
        return params

    def _allows(self, mode: str) -> bool:
        """Whether the organisation's rules and Codex's feature flags permit it."""
        preset = _PRESETS[mode]
        if self.profiles is not None and not any(
            p.get("id") == preset.profile and p.get("allowed") is not False
            for p in self.profiles
        ):
            return False
        for key, value in (
            ("allowedSandboxModes", preset.sandbox),
            ("allowedApprovalPolicies", preset.approval_policy),
        ):
            allowed = self.requirements.get(key)
            if allowed is not None and value not in allowed:
                return False
        reviewers = self.requirements.get("allowedApprovalsReviewers")
        if preset.reviewer != "auto_review":
            return reviewers is None or preset.reviewer in reviewers
        features = (
            self.config.get("features"),
            self.requirements.get("featureRequirements"),
        )
        return (
            reviewers is None or any(name in reviewers for name in _AUTO_REVIEWERS)
        ) and not any((f or {}).get("guardian_approval") is False for f in features)


def settings_of_thread(response: Mapping[str, Any]) -> dict[str, Any]:
    """A thread's permissions, read from the answer to ``thread/start``, as
    ``turn/start`` takes them."""
    settings = {
        "approvalPolicy": response.get("approvalPolicy"),
        "approvalsReviewer": response.get("approvalsReviewer"),
    }
    profile = (response.get("activePermissionProfile") or {}).get("id")
    if profile:
        settings["permissions"] = profile
    else:
        settings["sandboxPolicy"] = response.get("sandbox")
    return {key: value for key, value in settings.items() if value is not None}


def is_read_only(settings: Optional[Mapping[str, Any]]) -> bool:
    settings = settings or {}
    sandbox = settings.get("sandboxPolicy") or {}
    return (
        settings.get("permissions") == ":read-only" or sandbox.get("type") == "readOnly"
    )
