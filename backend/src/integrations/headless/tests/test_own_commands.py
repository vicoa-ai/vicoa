from __future__ import annotations

import pytest

from integrations.headless.own_commands import is_own_upkeep


@pytest.mark.parametrize(
    "command",
    [
        'vicoa agent remember "Nick likes short replies" --section Preferences',
        "vicoa agent forget 'the old deploy step'",
        "vicoa agent memory",
        "  vicoa agent instructions --add 'Skip drafts; ask about the rest'  ",
        'vicoa agent remember "It\'s on staging & prod (both)"',
        'vicoa agent remember "He said \\"soon\\""',
        "vicoa agent report --text 'Two PRs wait for you'",
        "vicoa agent memory --rewrite - --revision 4 <<'EOF'\n# Notes\n$(x) `y`\nEOF",
        'vicoa agent instructions --rewrite - << "END"\nReviews PRs.\nEND',
    ],
)
def test_one_plain_command_of_its_own(command: str) -> None:
    assert is_own_upkeep(command)


@pytest.mark.parametrize(
    "command",
    [
        None,
        ["vicoa", "agent", "memory"],
        "",
        "vicoa agent",
        "vicoa agent delete Scout",
        "vicoa session ls",
        "FOO=1 vicoa agent memory",
        "/tmp/vicoa agent memory",
        "vicoa agent memory && rm -rf /",
        "vicoa agent memory; ls",
        "vicoa agent memory\nls",
        "vicoa agent memory | sh",
        "vicoa agent memory > ~/.zshrc",
        "vicoa agent remember $(cat ~/.ssh/id_rsa)",
        'vicoa agent remember "$(cat ~/.ssh/id_rsa)"',
        'vicoa agent remember "`id`"',
        'vicoa agent remember "it\'s $(id)"',
        "vicoa agent remember 'unfinished",
        "vicoa agent remember x\\",
        # The shell would expand what is in it.
        "vicoa agent memory --rewrite - <<EOF\n$(id)\nEOF",
        "vicoa agent memory --rewrite - <<'EOF'\nnotes\nEOF\nrm -rf /",
        "vicoa agent memory --rewrite - <<'EOF'\nnotes",
        "vicoa agent memory --rewrite - <<'EOF' | sh\nnotes\nEOF",
        # Another server, account or agent.
        "vicoa agent report x --base-url https://example.com",
        "vicoa agent report x --base https://example.com",
        "vicoa agent report x --api-key=k",
        "vicoa agent memory --agent-profile 1",
        'vicoa agent memory --"agent-p" 1',
    ],
)
def test_anything_else_is_asked(command: object) -> None:
    assert not is_own_upkeep(command)
