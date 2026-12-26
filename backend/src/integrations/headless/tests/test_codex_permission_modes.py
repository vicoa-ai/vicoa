from __future__ import annotations

from typing import Any, Dict, List, Mapping, Optional

import pytest

from integrations.headless.codex.permission_modes import (
    CodexPermissions,
    is_read_only,
    settings_of_thread,
)

_BUILT_IN = [
    {"id": ":read-only", "allowed": True},
    {"id": ":workspace", "allowed": True},
    {"id": ":danger-full-access", "allowed": True},
]


def _codex(
    config: Optional[Mapping[str, Any]] = None,
    requirements: Optional[Mapping[str, Any]] = None,
    profiles: Optional[List[Dict[str, Any]]] = None,
) -> CodexPermissions:
    return CodexPermissions(
        profiles=_BUILT_IN if profiles is None else profiles,
        config=config or {},
        requirements=requirements or {},
    )


_OLD_CODEX = CodexPermissions(profiles=None, config={}, requirements={})


def _offered(codex: CodexPermissions) -> Dict[str, str]:
    return {entry["id"]: entry["label"] for entry in codex.entries}


def test_choices_without_permissions_in_the_config() -> None:
    codex = _codex()
    assert codex.entries == [
        {"id": "default", "label": "Ask for approval", "is_default": True},
        {"id": "auto", "label": "Approve for me"},
        {"id": "bypassPermissions", "label": "Full Access"},
        {"id": "readOnly", "label": "Read Only"},
    ]
    assert not codex.default_follows_config


@pytest.mark.parametrize(
    "config",
    [
        {"approval_policy": "never"},
        {"sandbox_mode": "danger-full-access"},
        {"sandbox_workspace_write": {"network_access": True}},
        {"approvals_reviewer": "auto_review"},
    ],
)
def test_the_users_own_settings_are_the_default_choice(config: Dict[str, Any]) -> None:
    codex = _codex(config)
    assert codex.entries[:2] == [
        {"id": "default", "label": "Custom (config.toml)", "is_default": True},
        {"id": "ask", "label": "Ask for approval"},
    ]
    assert codex.thread_params("default") == codex.turn_params("default") == {}
    assert codex.follows_config("default")


def test_a_reviewer_who_is_the_user_changes_nothing() -> None:
    assert not _codex({"approvals_reviewer": "user"}).default_follows_config


def test_custom_profiles_are_offered_by_name() -> None:
    codex = _codex(
        {"default_permissions": "docs", "approval_policy": "untrusted"},
        profiles=[
            *_BUILT_IN,
            {"id": "docs", "allowed": True},
            {"id": "blocked", "allowed": False},
        ],
    )
    assert _offered(codex)["profile:docs"] == "docs"
    assert "profile:blocked" not in _offered(codex)
    assert codex.turn_params("profile:docs") == {
        "permissions": "docs",
        "approvalPolicy": "untrusted",
        "approvalsReviewer": "user",
    }


@pytest.mark.parametrize("mode", ["default", "auto", "bypassPermissions", "readOnly"])
def test_every_mode_states_every_setting(mode: str) -> None:
    for codex, sandbox in ((_codex(), "permissions"), (_OLD_CODEX, "sandboxPolicy")):
        assert set(codex.turn_params(mode)) == {
            "approvalPolicy",
            "approvalsReviewer",
            sandbox,
        }


def test_what_the_modes_set() -> None:
    codex = _codex()
    assert codex.thread_params("default") == {
        "permissions": ":workspace",
        "approvalPolicy": "on-request",
        "approvalsReviewer": "user",
    }
    assert codex.thread_params("auto")["approvalsReviewer"] == "auto_review"
    assert codex.thread_params("bypassPermissions") == {
        "permissions": ":danger-full-access",
        "approvalPolicy": "never",
        "approvalsReviewer": "user",
    }
    assert codex.thread_params("readOnly")["permissions"] == ":read-only"


def test_a_codex_without_profiles_takes_a_sandbox() -> None:
    assert _OLD_CODEX.entries == []
    assert _OLD_CODEX.thread_params("bypassPermissions")["sandbox"] == (
        "danger-full-access"
    )
    assert _OLD_CODEX.turn_params("bypassPermissions")["sandboxPolicy"] == {
        "type": "dangerFullAccess"
    }


@pytest.mark.parametrize(
    ("requirements", "missing"),
    [
        ({"allowedApprovalPolicies": ["on-request"]}, {"bypassPermissions"}),
        (
            {"allowedSandboxModes": ["read-only", "workspace-write"]},
            {"bypassPermissions"},
        ),
        ({"allowedApprovalsReviewers": ["user"]}, {"auto"}),
        ({"featureRequirements": {"guardian_approval": False}}, {"auto"}),
    ],
)
def test_the_organisations_rules_take_choices_away(
    requirements: Dict[str, Any], missing: set[str]
) -> None:
    codex = _codex(requirements=requirements)
    everything = {"default", "auto", "bypassPermissions", "readOnly"}
    assert set(_offered(codex)) == everything - missing
    for mode in missing:
        assert codex.resolve(mode) == "default"


def test_the_config_can_turn_auto_review_off() -> None:
    assert "auto" not in _offered(_codex({"features": {"guardian_approval": False}}))


def test_asking_ruled_out_leaves_codexs_own_settings() -> None:
    codex = _codex(requirements={"allowedApprovalPolicies": ["never"]})
    assert codex.follows_config("default")
    assert "ask" not in _offered(codex)
    assert codex.resolve("ask") == "default"


@pytest.mark.parametrize(
    ("config", "asked", "unattended", "runs"),
    [
        ({}, None, False, "default"),
        ({}, "ask", False, "default"),
        ({}, "profile:gone", False, "default"),
        ({}, "default", True, "auto"),
        ({}, "ask", True, "default"),
        ({}, "readOnly", True, "readOnly"),
        ({"approval_policy": "never"}, "default", True, "default"),
        ({"approval_policy": "never"}, "ask", False, "ask"),
        ({"approval_policy": "never"}, "profile:gone", False, "ask"),
    ],
)
def test_the_mode_a_session_runs_in(
    config: Dict[str, Any], asked: Optional[str], unattended: bool, runs: str
) -> None:
    assert _codex(config).resolve(asked, unattended=unattended) == runs


def test_unattended_without_auto_review_still_asks() -> None:
    codex = _codex(requirements={"allowedApprovalsReviewers": ["user"]})
    assert codex.resolve("default", unattended=True) == "default"


def test_a_threads_settings_as_a_turn_takes_them() -> None:
    answer = {
        "approvalPolicy": "on-request",
        "approvalsReviewer": "user",
        "sandbox": {"type": "readOnly"},
        "model": "gpt-5.5",
    }
    settings = settings_of_thread(answer)
    assert settings == {
        "approvalPolicy": "on-request",
        "approvalsReviewer": "user",
        "sandboxPolicy": {"type": "readOnly"},
    }
    assert is_read_only(settings)

    named = settings_of_thread({**answer, "activePermissionProfile": {"id": "docs"}})
    assert named["permissions"] == "docs" and "sandboxPolicy" not in named
    assert not is_read_only(named)
    assert not is_read_only(None)
