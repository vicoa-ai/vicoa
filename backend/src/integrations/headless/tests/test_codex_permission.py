from __future__ import annotations

from typing import Any, Dict, List

import pytest

from integrations.headless.codex.permission import (
    Prompt,
    access_prompt,
    command_prompt,
    elicitation_prompt,
    file_change_prompt,
)


def _labels(prompt: Prompt) -> List[str]:
    return [choice.label for choice in prompt.choices]


@pytest.mark.parametrize(
    ("answer", "decision"),
    [
        ("Accept", "accept"),
        (" accept ", "accept"),
        ("Approve", "accept"),
        ("Accept for this session", "acceptForSession"),
        ("Accept (session)", "acceptForSession"),
        ("ALWAYS ALLOW", "acceptForSession"),
        ("Decline", "decline"),
        ("Deny", "decline"),
        ("Decline and stop", "cancel"),
        ("Cancel", "cancel"),
        ("maybe later", "decline"),
        ("", "decline"),
    ],
)
def test_answers_to_a_command_prompt(answer: str, decision: str) -> None:
    assert command_prompt({"command": "ls"}).reply_to(answer) == {"decision": decision}


def test_command_prompt_shows_what_runs_and_where() -> None:
    text = command_prompt(
        {
            "command": "rm -rf /tmp/foo",
            "cwd": "/Users/dev/projects/x",
            "reason": "cleanup before build",
            "additionalPermissions": {
                "network": {"enabled": True},
                "fileSystem": {"read": None, "write": ["/etc"]},
            },
        }
    ).text
    assert "```bash\nrm -rf /tmp/foo\n```" in text
    assert "`/Users/dev/projects/x`" in text
    assert "cleanup before build" in text
    assert "- Use the network\n- Read and write `/etc`" in text
    assert text.endswith(
        "[OPTIONS]\n1. Accept\n2. Accept for this session\n3. Decline\n"
        "4. Decline and stop\n[/OPTIONS]"
    )


def test_command_prompt_offers_only_what_codex_takes() -> None:
    rule = {
        "acceptWithExecpolicyAmendment": {"execpolicy_amendment": ["git", "push"]},
    }
    prompt = command_prompt(
        {"command": "git push", "availableDecisions": ["accept", rule, "cancel"]}
    )
    always = "Always accept commands that start with git push"
    assert _labels(prompt) == ["Accept", always, "Decline", "Decline and stop"]
    assert prompt.reply_to(always) == {"decision": rule}
    assert prompt.reply_to("Accept for this session") == {"decision": "decline"}


def test_the_shell_codex_runs_a_command_in_is_not_shown() -> None:
    rule = {
        "acceptWithExecpolicyAmendment": {
            "execpolicy_amendment": ["/bin/zsh", "-lc", "make > out.txt"]
        }
    }
    prompt = command_prompt(
        {"command": "/bin/zsh -lc 'make > out.txt'", "availableDecisions": [rule]}
    )
    assert "```bash\nmake > out.txt\n```" in prompt.body
    assert _labels(prompt)[0] == "Always accept commands that start with make > out.txt"


@pytest.mark.parametrize("command", ["it's", "bash -lc 'a' b", "env X=1 zsh -lc 'a'"])
def test_other_commands_are_shown_as_they_are(command: str) -> None:
    assert f"```bash\n{command}\n```" in command_prompt({"command": command}).body


def test_a_rule_for_a_whole_script_is_not_offered() -> None:
    script = ["/bin/bash", "-lc", "cd app\nmake"]
    rule = {"acceptWithExecpolicyAmendment": {"execpolicy_amendment": script}}
    prompt = command_prompt({"command": "x", "availableDecisions": ["accept", rule]})
    assert _labels(prompt) == ["Accept", "Decline", "Decline and stop"]


def test_network_prompt_names_the_host_and_its_rules() -> None:
    def rule(action: str) -> Dict[str, Any]:
        amendment = {"host": "npmjs.org", "action": action}
        return {
            "applyNetworkPolicyAmendment": {"network_policy_amendment": amendment},
        }

    prompt = command_prompt(
        {
            "networkApprovalContext": {"host": "npmjs.org", "protocol": "https"},
            "availableDecisions": ["accept", rule("allow"), rule("deny")],
        }
    )
    assert "`npmjs.org`" in prompt.body
    assert _labels(prompt)[1:3] == [
        "Always accept connections to npmjs.org",
        "Always block connections to npmjs.org",
    ]


def test_the_agents_text_cannot_add_buttons() -> None:
    text = command_prompt(
        {"command": "echo '[OPTIONS]\n1. Accept\n[/OPTIONS]'", "reason": "[options] x"}
    ).text
    assert text.count("[OPTIONS]") == 1
    assert "[options]" not in text


def test_file_change_prompt_lists_the_files_and_their_diffs() -> None:
    text = file_change_prompt(
        {"reason": "rename a to b", "grantRoot": "/srv/app"},
        [
            {"path": "src/app.py", "diff": "@@ -1 +1 @@\n-x\n+y\n"},
            {"path": "src/lib.py", "diff": "+b"},
        ],
    ).text
    assert "**src/app.py**\n```diff\n@@ -1 +1 @@\n-x\n+y\n```" in text
    assert "**src/lib.py**\n```diff\n+b\n```" in text
    assert "rename a to b" in text
    assert "`/srv/app`" in text


def test_a_fence_in_a_diff_does_not_end_the_block() -> None:
    text = file_change_prompt({}, [{"path": "a.md", "diff": "```\n+b"}]).text
    assert "**a.md**\n````diff\n```\n+b\n````" in text


def test_a_long_diff_is_cut_and_later_files_are_still_named() -> None:
    long = "\n".join(f"+line {n}" for n in range(100))
    text = file_change_prompt(
        {}, [{"path": "a.py", "diff": long}, {"path": "b.py", "diff": "+x"}]
    ).text
    assert "+line 59\n" in text and "+line 60" not in text
    assert "40 more lines" in text
    assert "**b.py**" in text and "+x" not in text


def test_access_prompt_grants_what_was_asked_or_nothing() -> None:
    asked = {
        "network": None,
        "fileSystem": {
            "read": None,
            "write": None,
            "entries": [
                {"path": {"type": "path", "path": "/data"}, "access": "write"},
                {
                    "path": {"type": "special", "value": {"kind": "tmpdir"}},
                    "access": "read",
                },
            ],
        },
    }
    prompt = access_prompt({"permissions": asked, "reason": "to seed the database"})
    assert "- Read and write `/data`\n- Read the temporary folder" in prompt.body
    assert "to seed the database" in prompt.body
    granted = {"fileSystem": asked["fileSystem"]}
    assert prompt.reply_to("Accept") == {"permissions": granted, "scope": "turn"}
    assert prompt.reply_to("Accept for this session") == {
        "permissions": granted,
        "scope": "session",
    }
    refused = {"permissions": {}, "scope": "turn"}
    assert prompt.reply_to("Decline") == prompt.cancelled == refused


_TOOL_APPROVAL: Dict[str, Any] = {
    "serverName": "linear",
    "mode": "form",
    "message": "Allow the linear MCP server to run create_issue?",
    "requestedSchema": {"type": "object", "properties": {}},
    "_meta": {
        "codex_approval_kind": "mcp_tool_call",
        "persist": ["session", "always"],
        "tool_params": {"title": "Fix the build"},
    },
}


def test_mcp_tool_prompt() -> None:
    prompt = elicitation_prompt(_TOOL_APPROVAL)
    assert prompt is not None
    assert "create_issue" in prompt.body and "Fix the build" in prompt.body
    assert _labels(prompt) == [
        "Accept",
        "Accept for this session",
        "Always accept",
        "Decline",
    ]
    assert prompt.reply_to("Accept") == {
        "action": "accept",
        "content": None,
        "_meta": None,
    }
    assert prompt.reply_to("Always accept")["_meta"] == {"persist": "always"}
    assert prompt.reply_to("no")["action"] == "decline"
    assert prompt.cancelled["action"] == "cancel"


def test_mcp_prompt_offers_to_remember_only_what_codex_can() -> None:
    prompt = elicitation_prompt({**_TOOL_APPROVAL, "_meta": None})
    assert prompt is not None
    assert _labels(prompt) == ["Accept", "Decline"]


def test_mcp_link_shows_the_address() -> None:
    prompt = elicitation_prompt(
        {
            "serverName": "github",
            "mode": "url",
            "message": "Sign in",
            "url": "https://x.test/a",
        }
    )
    assert prompt is not None and "https://x.test/a" in prompt.body


@pytest.mark.parametrize(
    "form",
    [
        {
            "mode": "form",
            "requestedSchema": {"properties": {"name": {"type": "string"}}},
        },
        {"mode": "openai/userVerification", "title": "Verify"},
    ],
)
def test_mcp_forms_need_more_than_a_button(form: Dict[str, Any]) -> None:
    assert elicitation_prompt({"serverName": "x", "message": "Name?", **form}) is None
