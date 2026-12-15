import re

import pytest

from integrations.headless.antigravity import spec as antigravity_spec
from integrations.headless.generic_acp import GENERIC_ACP_AGENTS
from integrations.headless.pi_family.spec import PI_FAMILY_AGENTS
from protocol.agent_catalog import AGENT_CATALOG
from protocol.command_agents import (
    FOLDER_SCANNED_AGENTS,
    MAX_COMMAND_AGENT_LENGTH,
    command_agent_key,
    command_agent_key_for_sync,
)
from shared.database.models import SlashCommands

CATALOG_AGENTS = AGENT_CATALOG["agents"] + AGENT_CATALOG["acp_catalog"]
CATALOG_NAMES = sorted(
    {(agent["id"], agent["id"]) for agent in CATALOG_AGENTS}
    | {(agent["label"], agent["id"]) for agent in CATALOG_AGENTS}
    | {(s.display_name, s.catalog_id) for s in GENERIC_ACP_AGENTS.values()}
    | {(s.display_name, s.catalog_id) for s in PI_FAMILY_AGENTS.values()}
    | {(antigravity_spec.DISPLAY_NAME, antigravity_spec.CATALOG_ID)}
)


def _as_clients_squash_it(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


@pytest.mark.parametrize(("name", "agent_id"), CATALOG_NAMES)
def test_every_catalog_name_resolves_to_its_own_id(name: str, agent_id: str) -> None:
    for spelling in (
        name,
        name.upper(),
        f"  {name} ",
        name.replace(" ", "-"),
        _as_clients_squash_it(name),
    ):
        assert command_agent_key(spelling) == agent_id


def test_no_two_catalog_agents_share_a_name() -> None:
    ids_by_name: dict[str, set[str]] = {}
    for name, agent_id in CATALOG_NAMES:
        ids_by_name.setdefault(_as_clients_squash_it(name), set()).add(agent_id)

    assert {name: ids for name, ids in ids_by_name.items() if len(ids) > 1} == {}


@pytest.mark.parametrize(
    ("name", "key"),
    [
        ("My Agent", "my agent"),
        (" my-agent ", "my-agent"),
        ("Gemini Nightly", "gemini nightly"),
        ("Pi 助手", "pi 助手"),
        ("智能体", "智能体"),
        ("--", "--"),
    ],
)
def test_another_agent_keeps_its_own_name(name: str, key: str) -> None:
    assert command_agent_key(name) == key
    assert command_agent_key_for_sync(name) == key


@pytest.mark.parametrize("agent_id", sorted(FOLDER_SCANNED_AGENTS))
def test_only_the_exact_id_may_replace_a_folder_scanned_list(agent_id: str) -> None:
    assert command_agent_key_for_sync(agent_id) == agent_id

    other_names = {name for name, id_ in CATALOG_NAMES if id_ == agent_id}
    for name in (other_names | {agent_id.upper(), f" {agent_id}"}) - {agent_id}:
        with pytest.raises(ValueError, match=f"exact agent type '{agent_id}'"):
            command_agent_key_for_sync(name)


@pytest.mark.parametrize("name", ["", "   ", "x" * (MAX_COMMAND_AGENT_LENGTH + 1)])
def test_a_name_that_cannot_be_a_key_is_refused(name: str) -> None:
    with pytest.raises(ValueError):
        command_agent_key_for_sync(name)


def test_the_length_limit_is_the_columns() -> None:
    column = SlashCommands.__table__.c.agent_type

    assert column.type.length == MAX_COMMAND_AGENT_LENGTH
