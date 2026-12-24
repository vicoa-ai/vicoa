"""Tests for the `scan-commands` RPC and the multi-agent command/skill scanner."""

import json
import subprocess
from pathlib import Path
from typing import Any

import pytest

from integrations.cli_wrappers.claude_code.command_sync import (
    _extract_command_description,
    scan_agent_commands,
    scan_claude_commands,
    scan_codex_commands,
)
from integrations.headless.command_index import (
    save_agent_commands,
    saved_commands_dir,
)
from integrations.headless.generic_acp import effective_acp_agents
from vicoa.rpc import command_index

CODEX_BUILT_INS = {"compact", "review", "goal"}


@pytest.fixture()
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    fake_home = tmp_path / "home"
    fake_home.mkdir()
    monkeypatch.setattr(Path, "home", staticmethod(lambda: fake_home))
    return fake_home


def _write_skill(root: Path, name: str, description: str) -> None:
    skill_dir = root / name
    skill_dir.mkdir(parents=True)
    (skill_dir / "SKILL.md").write_text(
        f"---\nname: {name}\ndescription: {description}\n---\n\nBody.\n",
        encoding="utf-8",
    )


# ---------------------------------------------------------------------------
# Frontmatter parsing
# ---------------------------------------------------------------------------


def test_block_scalar_description_reads_the_following_lines():
    content = (
        "---\n"
        "name: caveman\n"
        "description: >\n"
        "  Ultra-compressed communication mode.\n"
        "  Cuts token usage.\n"
        "---\n"
        "# Caveman\n"
    )
    assert (
        _extract_command_description(content, "caveman")
        == "Ultra-compressed communication mode. Cuts token usage."
    )


def test_plain_description_still_wins_over_body():
    content = "---\ndescription: One liner\n---\n# Heading\n"
    assert _extract_command_description(content, "x") == "One liner"


def test_indented_description_key_is_not_a_top_level_match():
    content = (
        "---\nmetadata:\n  description: nested value\ndescription: real value\n---\n"
    )
    assert _extract_command_description(content, "x") == "real value"


# ---------------------------------------------------------------------------
# Scanners: kind tagging and per-agent sources
# ---------------------------------------------------------------------------


def test_claude_scan_tags_commands_and_skills(home: Path, tmp_path: Path):
    commands_dir = home / ".claude" / "commands"
    commands_dir.mkdir(parents=True)
    (commands_dir / "ship.md").write_text(
        "---\ndescription: Ship it\n---\n", encoding="utf-8"
    )
    _write_skill(home / ".claude" / "skills", "review", "Review things")

    project = tmp_path / "project"
    project.mkdir()
    scanned = scan_claude_commands(project_root=project)

    assert scanned["ship"] == {"description": "Ship it", "kind": "command"}
    assert scanned["review"] == {"description": "Review things", "kind": "skill"}


def test_scan_ignores_skill_md_nested_inside_a_skill(home: Path, tmp_path: Path):
    """Only a direct child of the skills root is a skill. A bundle's vendored
    ``node_modules`` / ``test`` fixtures carrying their own ``SKILL.md`` are
    supporting files, not installed skills, and must not be scanned."""
    skills_root = home / ".claude" / "skills"
    _write_skill(skills_root, "gstack", "The gstack bundle")
    for buried in ("node_modules/playwright/skills/cli", "test/fixtures/alpha"):
        deep = skills_root / "gstack" / buried
        deep.mkdir(parents=True)
        (deep / "SKILL.md").write_text(
            "---\nname: x\ndescription: vendored\n---\n", encoding="utf-8"
        )

    scanned = scan_claude_commands(project_root=tmp_path / "project")

    assert scanned["gstack"] == {"description": "The gstack bundle", "kind": "skill"}
    # Neither the leaf name nor the old ``:``-joined path leaks in.
    assert "cli" not in scanned
    assert "alpha" not in scanned
    assert not any(":" in name for name in scanned)


def test_scan_skips_command_and_skill_files_that_are_not_text(
    home: Path, tmp_path: Path
):
    """A ZIP renamed to SKILL.md once reached the server as a description full
    of NULs and failed the whole sync. Non-text files are skipped, not listed
    with a garbage description, and the rest of the scan is unaffected."""
    skills_root = home / ".claude" / "skills"
    _write_skill(skills_root, "review", "Review things")
    (skills_root / "zipped").mkdir()
    (skills_root / "zipped" / "SKILL.md").write_bytes(
        b"PK\x03\x04\x14\x00\x08\x00\x08\x00" + bytes(range(256))
    )
    commands_dir = home / ".claude" / "commands"
    commands_dir.mkdir(parents=True)
    (commands_dir / "ship.md").write_text("# Ship it\n", encoding="utf-8")
    # Decodes as UTF-8 without error, with a NUL after every character.
    (commands_dir / "wide.md").write_bytes("# Wide\n".encode("utf-16-le"))
    (commands_dir / "latin.md").write_bytes("# Caf\xe9\n".encode("latin-1"))

    scanned = scan_claude_commands(project_root=tmp_path / "project")

    assert set(scanned) == {"review", "ship"}


def test_scan_reads_front_matter_behind_a_bom(home: Path, tmp_path: Path):
    skill_dir = home / ".claude" / "skills" / "bom"
    skill_dir.mkdir(parents=True)
    (skill_dir / "SKILL.md").write_text(
        "---\nname: bom\ndescription: Saved by Notepad\n---\n", encoding="utf-8-sig"
    )

    scanned = scan_claude_commands(project_root=tmp_path / "project")

    assert scanned["bom"]["description"] == "Saved by Notepad"


def test_scan_reads_a_large_file_cut_inside_a_multibyte_character(
    home: Path, tmp_path: Path
):
    """Only the start of a file is read; a cut through a multi-byte character
    must not make a long, valid file look like binary."""
    commands_dir = home / ".claude" / "commands"
    commands_dir.mkdir(parents=True)
    body = "---\ndescription: Long one\n---\n" + "中" * 40_000
    (commands_dir / "long.md").write_text(body, encoding="utf-8")

    scanned = scan_claude_commands(project_root=tmp_path / "project")

    assert scanned["long"]["description"] == "Long one"


def test_codex_scan_reads_prompts_and_all_skill_dirs(home: Path, tmp_path: Path):
    prompts = home / ".codex" / "prompts"
    prompts.mkdir(parents=True)
    (prompts / "fix.md").write_text(
        "---\ndescription: Fix bug\n---\n", encoding="utf-8"
    )

    _write_skill(home / ".agents" / "skills", "deploy", "Deploy the app")
    _write_skill(home / ".codex" / "skills", "lint", "Lint code")

    project = tmp_path / "project"
    _write_skill(project / ".agents" / "skills", "deploy", "Repo-scoped deploy")

    scanned = scan_codex_commands(project_root=project)

    assert scanned["fix"] == {"description": "Fix bug", "kind": "command"}
    assert scanned["lint"]["kind"] == "skill"
    assert scanned["lint"]["insert"] == "$lint"
    # Repo-scoped skill overrides the global one of the same name.
    assert scanned["deploy"]["description"] == "Repo-scoped deploy"
    assert scanned["deploy"]["insert"] == "$deploy"


def test_codex_scan_skips_hidden_system_skills(home: Path):
    _write_skill(home / ".codex" / "skills" / ".system", "internal", "Hidden")
    assert "internal" not in scan_codex_commands()


def test_codex_scan_lists_the_built_ins_vicoa_carries_out(home: Path):
    scanned = scan_codex_commands()
    assert set(scanned) == CODEX_BUILT_INS
    assert all(
        entry["kind"] == "command" and entry["description"]
        for entry in scanned.values()
    )


def test_codex_built_ins_against_the_users_own(home: Path):
    prompts = home / ".codex" / "prompts"
    prompts.mkdir(parents=True)
    (prompts / "compact.md").write_text("Never sent\n", encoding="utf-8")
    _write_skill(home / ".codex" / "skills", "review", "My review")

    scanned = scan_codex_commands()

    assert scanned["compact"]["description"] != "Never sent"
    assert scanned["review"] == {
        "description": "My review",
        "kind": "skill",
        "insert": "$review",
    }


def test_agents_without_a_local_source_scan_empty(home: Path):
    assert scan_agent_commands("opencode") == {}
    assert scan_agent_commands("amp") == {}


# ---------------------------------------------------------------------------
# RPC handler
# ---------------------------------------------------------------------------


def test_scan_commands_returns_sorted_entries_with_hash(home: Path):
    _write_skill(home / ".agents" / "skills", "b-skill", "B")
    prompts = home / ".codex" / "prompts"
    prompts.mkdir(parents=True)
    (prompts / "a-prompt.md").write_text("Prompt A\n", encoding="utf-8")

    result = command_index.scan_commands("codex")

    assert [c["name"] for c in result["commands"]] == sorted(
        {"a-prompt", "b-skill"} | CODEX_BUILT_INS
    )
    assert result["command_count"] == 2 + len(CODEX_BUILT_INS)
    assert result["hash"]
    assert result["scanned_at"] > 0


def test_scan_commands_known_hash_short_circuits(home: Path):
    _write_skill(home / ".claude" / "skills", "foo", "Foo")

    first = command_index.scan_commands("claude")
    second = command_index.scan_commands("claude", known_hash=first["hash"])

    assert second == {"unchanged": True, "hash": first["hash"]}


def test_scan_commands_missing_cwd_still_scans_globals(home: Path):
    _write_skill(home / ".agents" / "skills", "foo", "Foo")

    result = command_index.scan_commands("codex", cwd="/does/not/exist")

    assert "foo" in [c["name"] for c in result["commands"]]


def test_scan_commands_rejects_bad_agent_type(home: Path):
    assert command_index.scan_commands("") == {"error": "invalid_agent_type"}


# ---------------------------------------------------------------------------
# Saved command lists
# ---------------------------------------------------------------------------


def _git(folder: Path, *args: str) -> None:
    identity = ["-c", "user.name=Alpha", "-c", "user.email=alpha@example.com"]
    subprocess.run(
        ["git", "-C", str(folder), *identity, *args], check=True, capture_output=True
    )


def _repo(folder: Path) -> Path:
    folder.mkdir()
    _git(folder, "init", "-q")
    _git(folder, "commit", "-q", "--allow-empty", "-m", "start")
    return folder


def _save(agent_id: str, folder: Path, *names: str) -> None:
    save_agent_commands(
        agent_id, str(folder), {name: {"description": f"Run {name}"} for name in names}
    )


def _scan_names(agent_type: str, folder: Path | None = None) -> list[str]:
    cwd = None if folder is None else str(folder)
    return [c["name"] for c in command_index.scan_commands(agent_type, cwd)["commands"]]


def _add_providers(config_path: Path, providers: dict[str, Any]) -> None:
    config_path.write_text(
        json.dumps({"agents": {"providers": providers}}), encoding="utf-8"
    )
    assert providers.keys() <= effective_acp_agents(refresh=True).keys()


def test_scan_commands_returns_the_saved_list_sorted_with_a_hash(home: Path):
    project = _repo(home / "alpha")
    _save("copilot", project, "review", "compact")

    result = command_index.scan_commands("copilot", str(project))

    assert result["commands"] == [
        {"name": "compact", "description": "Run compact", "kind": "command"},
        {"name": "review", "description": "Run review", "kind": "command"},
    ]
    assert result["command_count"] == 2
    again = command_index.scan_commands("copilot", str(project), result["hash"])
    assert again == {"unchanged": True, "hash": result["hash"]}

    _save("copilot", project, "plan")
    assert _scan_names("copilot", project) == ["plan"]


def test_a_saved_list_belongs_to_one_agent_and_one_project(home: Path):
    alpha, beta = _repo(home / "alpha"), _repo(home / "beta")
    _save("copilot", alpha, "review")

    assert _scan_names("copilot", alpha) == ["review"]
    assert _scan_names("copilot", beta) == []
    assert _scan_names("copilot", home) == []
    assert _scan_names("copilot") == []
    assert _scan_names("cursor", alpha) == []


def test_worktrees_and_subfolders_share_the_repo_list(home: Path):
    project = _repo(home / "alpha")
    worktree = home / "elsewhere"
    _git(project, "worktree", "add", "-q", str(worktree), "-b", "topic")
    (project / "src").mkdir()
    (worktree / "src").mkdir()
    everywhere = (project, project / "src", worktree, worktree / "src")

    for saved_from in everywhere:
        name = f"from-{saved_from.relative_to(home).as_posix()}"
        _save("copilot", saved_from, name)
        for folder in everywhere:
            assert _scan_names("copilot", folder) == [name]


def test_outside_git_the_project_is_the_folder(home: Path):
    (home / "notes" / "drafts").mkdir(parents=True)
    _save("copilot", home / "notes", "review")

    assert _scan_names("copilot", home / "notes") == ["review"]
    assert _scan_names("copilot", home / "notes" / "drafts") == []


def test_a_deleted_worktree_scans_empty(home: Path):
    project = _repo(home / "alpha")
    worktree = home / "elsewhere"
    _git(project, "worktree", "add", "-q", str(worktree), "-b", "topic")
    _save("copilot", worktree, "review")
    _git(project, "worktree", "remove", str(worktree))

    assert _scan_names("copilot", worktree) == []
    assert _scan_names("copilot", project) == ["review"]


@pytest.mark.parametrize(
    "damaged",
    [
        b"",
        b'{"commands": {"review": {"descr',
        b"\xff\xfe\x00",
        b"[]",
        b'{"commands": ["review"]}',
    ],
)
def test_a_damaged_saved_list_scans_empty(home: Path, damaged: bytes):
    _save("copilot", home, "review")
    (saved,) = saved_commands_dir().iterdir()
    saved.write_bytes(damaged)

    assert _scan_names("copilot", home) == []


def test_half_an_emoji_in_a_saved_list_becomes_a_replacement_character(home: Path):
    cut = "\ud83d"
    save_agent_commands("pi", str(home), {f"go{cut}": {"description": f"Ship 🚀{cut}"}})

    result = command_index.scan_commands("pi", str(home))

    assert result["commands"] == [
        {"name": "go\ufffd", "description": "Ship 🚀\ufffd", "kind": "command"}
    ]
    json.dumps(result, ensure_ascii=False).encode("utf-8")


def test_no_agent_or_command_name_writes_outside_the_folder(home: Path):
    project = home / "alpha"
    project.mkdir()
    for agent_id in ("../../escape", "a/b", "..", "/tmp/escape"):
        _save(agent_id, project, "../../up", "/abs", "a/b")
        assert _scan_names(agent_id, project) == ["../../up", "/abs", "a/b"]

    written = {p for p in home.rglob("*") if p.is_file()}
    assert len(written) == 4
    assert {p.parent for p in written} == {saved_commands_dir()}


def test_claude_and_codex_still_scan_their_folders(
    home: Path, isolate_user_config: Path
):
    project = home / "alpha"
    project.mkdir()
    _write_skill(home / ".claude" / "skills", "claude-skill", "From Claude")
    _write_skill(home / ".codex" / "skills", "codex-skill", "From Codex")
    _add_providers(
        isolate_user_config,
        {
            "claude": {"extends": "acp", "label": "Mine", "command": ["alpha"]},
            "codex": {"extends": "acp", "label": "Mine too", "command": ["alpha"]},
        },
    )
    for agent_id in ("claude", "codex", "claude code"):
        _save(agent_id, project, "announced")

    for spelling in ("claude", "Claude", "Claude Code", "claude-code"):
        assert _scan_names(spelling, project) == ["claude-skill"]
    for spelling in ("codex", "Codex", "Codex CLI"):
        assert set(_scan_names(spelling, project)) == {"codex-skill"} | CODEX_BUILT_INS


def test_a_user_provider_named_like_claude_or_codex_has_its_own_list(
    home: Path, isolate_user_config: Path
):
    project = home / "alpha"
    project.mkdir()
    _write_skill(home / ".claude" / "skills", "claude-skill", "From Claude")
    _write_skill(home / ".codex" / "skills", "codex-skill", "From Codex")
    provider = {"extends": "acp", "label": "Claude", "command": ["alpha", "acp"]}
    _add_providers(
        isolate_user_config, {"my-claude": provider, "codex-nightly": provider}
    )

    assert _scan_names("my-claude", project) == []
    _save("my-claude", project, "review")
    _save("codex-nightly", project, "plan")

    assert _scan_names("my-claude", project) == ["review"]
    assert _scan_names("codex-nightly", project) == ["plan"]
    assert _scan_names("claude", project) == ["claude-skill"]


# ---------------------------------------------------------------------------
# Wiring: the daemon must route and advertise the method
# ---------------------------------------------------------------------------


def test_daemon_advertises_scan_commands_and_the_command_index_capability():
    from vicoa.machine_daemon import MachineDaemon

    daemon = MachineDaemon.__new__(MachineDaemon)
    assert "scan-commands" in daemon._supported_rpc_methods()
    assert "command-index" in daemon._capabilities()


def test_daemon_dispatches_scan_commands_to_the_handler(home: Path):
    from vicoa.machine_daemon import MachineDaemon

    _write_skill(home / ".claude" / "skills", "foo", "Foo")

    daemon = MachineDaemon.__new__(MachineDaemon)
    result = daemon._handle_rpc_request(
        {"method": "scan-commands", "params": {"agent_type": "claude"}}
    )

    assert result["commands"][0]["name"] == "foo"
    assert result["commands"][0]["kind"] == "skill"
