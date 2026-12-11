"""`to_spawn_metadata`: what a scheduled run sends the daemon, per agent.

A port of the web's `toSpawnMetadata` (apps/web/lib/agent-catalog.ts).
"""

from __future__ import annotations

from servers.scheduler.dispatch import to_spawn_metadata


def test_claude_and_codex_keep_their_own_keys() -> None:
    assert to_spawn_metadata(
        {"agent": "claude", "model": "claude-sonnet-5", "thinking_effort": "off"}, "go"
    ) == {
        "prompt": "go",
        "model": "claude-sonnet-5",
        "thinking_effort": "off",
        "enable_thinking": False,
    }
    assert to_spawn_metadata(
        {"agent": "codex", "model": "gpt-6-luna", "reasoning_effort": "ultra"}, None
    ) == {"model": "gpt-6-luna", "reasoning_effort": "ultra"}


def test_pi_family_and_acp_agents_send_their_effort() -> None:
    for agent in ("pi", "omp", "cursor"):
        assert to_spawn_metadata(
            {"agent": agent, "model": "anthropic/x", "thinking_effort": "high"}, None
        ) == {"model": "anthropic/x", "thinking_effort": "high"}, agent


def test_opencode_sends_its_variant() -> None:
    assert to_spawn_metadata(
        {"agent": "opencode", "model": "openai/gpt-x", "thinking_effort": "low"}, None
    ) == {"model": "openai/gpt-x", "thinking_effort": "low"}


def test_let_the_agent_pick_is_not_sent_as_a_model() -> None:
    for model in ("default", "auto"):
        assert to_spawn_metadata(
            {"agent": "pi", "model": model, "permission_mode": "default"}, None
        ) == {"permission_mode": "default"}
