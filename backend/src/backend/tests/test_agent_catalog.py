"""Tests for the agent catalog module and endpoint (plans/new-session-model-selection.md §5.1–5.2)."""

import hashlib
import json

from integrations.cli_wrappers.claude_code.monitoring.jsonl_monitor import (
    _CLAUDE_LABEL_TO_SLUG,
)
from protocol.agent_catalog import cli_version_at_least, opt_in_reasoning_effort
from shared.agent_catalog import (
    AGENT_CATALOG,
    AGENT_CATALOG_ETAG,
    AGENT_CATALOG_JSON,
    PERMISSION_MODES,
    REASONING_EFFORTS,
    THINKING_EFFORTS,
)


class TestAgentCatalogShape:
    """Verify the static catalog has the expected agents and enums."""

    def test_contains_expected_agents(self):
        agent_ids = {agent["id"] for agent in AGENT_CATALOG["agents"]}
        assert agent_ids == {
            "claude",
            "codex",
            "opencode",
            "cursor",
            "gemini",
            "copilot",
            "kimi",
            "hermes",
            "omp",
            "pi",
            "antigravity",
        }

    def test_claude_default_model_is_sonnet(self):
        claude = next(a for a in AGENT_CATALOG["agents"] if a["id"] == "claude")
        defaults = [m for m in claude["models"] if m.get("is_default")]
        assert len(defaults) == 1
        assert defaults[0]["id"] == "claude-sonnet-5"

    def test_xhigh_is_common_for_all_models(self):
        """`xhigh` is a common thinking effort — every Claude model can pick it."""
        claude = next(a for a in AGENT_CATALOG["agents"] if a["id"] == "claude")
        xhigh = next(e for e in claude["thinking_efforts"] if e["id"] == "xhigh")
        assert xhigh.get("opt_in") is not True

    def test_default_thinking_effort_is_high(self):
        """Agent-level default is `high`; Opus 4.7+ override to `xhigh`."""
        claude = next(a for a in AGENT_CATALOG["agents"] if a["id"] == "claude")
        defaults = [e for e in claude["thinking_efforts"] if e.get("is_default")]
        assert len(defaults) == 1
        assert defaults[0]["id"] == "high"

    def test_opus_55_takes_agent_level_high(self):
        """Opus 5.5 must not inherit Opus 5's `xhigh` override."""
        claude = next(a for a in AGENT_CATALOG["agents"] if a["id"] == "claude")
        opus_55 = next(m for m in claude["models"] if m["id"] == "claude-opus-5-5")
        assert opus_55.get("default_thinking_effort") is None

    def test_sonnet_55_follows_opus_55_and_takes_agent_level_high(self):
        claude = next(a for a in AGENT_CATALOG["agents"] if a["id"] == "claude")
        ids = [m["id"] for m in claude["models"]]
        assert ids[ids.index("claude-opus-5-5") + 1] == "claude-sonnet-5-5"
        sonnet_55 = next(m for m in claude["models"] if m["id"] == "claude-sonnet-5-5")
        assert sonnet_55.get("default_thinking_effort") is None

    def test_newest_claude_models_sit_with_their_family(self):
        """Fable 5.2 leads its family and Haiku 5.5 joins the newest tier after
        Sonnet 5.5. Claude Code defaults both to `medium`, so neither carries
        Fable 5's `xhigh` override, and neither is the picker default."""
        claude = next(a for a in AGENT_CATALOG["agents"] if a["id"] == "claude")
        ids = [m["id"] for m in claude["models"]]
        assert ids[:5] == [
            "claude-fable-5-2",
            "claude-fable-5",
            "claude-opus-5-5",
            "claude-sonnet-5-5",
            "claude-haiku-5-5",
        ]
        for model_id in ("claude-fable-5-2", "claude-haiku-5-5"):
            model = next(m for m in claude["models"] if m["id"] == model_id)
            assert model.get("default_thinking_effort") is None, model_id
            assert not model.get("is_default"), model_id

    def test_codex_gpt6_models_follow_the_default_in_upstream_order(self):
        """The gpt-6.x line sits right after the default, in codex's own list
        order; gpt-5.5 stays the only default."""
        codex = next(a for a in AGENT_CATALOG["agents"] if a["id"] == "codex")
        ids = [m["id"] for m in codex["models"]]
        assert ids[:5] == [
            "gpt-5.5",
            "gpt-6.2-sol",
            "gpt-6.2-astra",
            "gpt-6.1-terra",
            "gpt-6-luna",
        ]
        assert [m["id"] for m in codex["models"] if m.get("is_default")] == ["gpt-5.5"]
        # The only per-model field is the opt-in efforts list (max, ultra).
        for model in codex["models"]:
            assert set(model) <= {"id", "label", "is_default", "reasoning_efforts"}, (
                model["id"]
            )

    def test_terminal_label_map_mirrors_every_claude_model(self):
        """The terminal wrapper learns a /model pick from its label alone, so a
        catalog entry missing from that map never reaches session_config. Kept
        here, where CI collects it, so adding a model can't leave the map behind."""
        claude = next(a for a in AGENT_CATALOG["agents"] if a["id"] == "claude")
        assert _CLAUDE_LABEL_TO_SLUG == {m["label"]: m["id"] for m in claude["models"]}

    def test_only_200k_default_models_have_1m_variant(self):
        """Claude Code runs a `native_1m` model's bare id at 1M, so a `[1m]` row
        for it is a duplicate. Only Opus 4.6 / Sonnet 4.6 default to 200k."""
        claude = next(a for a in AGENT_CATALOG["agents"] if a["id"] == "claude")
        variants = {m["id"] for m in claude["models"] if m["id"].endswith("[1m]")}
        assert variants == {"claude-opus-4-6[1m]", "claude-sonnet-4-6[1m]"}

    def test_auto_is_common_and_default(self):
        """`auto` shows for every Claude model, including ones a client's
        baked-in catalog predates, and is the default permission mode."""
        claude = next(a for a in AGENT_CATALOG["agents"] if a["id"] == "claude")
        auto = next(e for e in claude["permission_modes"] if e["id"] == "auto")
        assert auto.get("opt_in") is not True
        defaults = [e["id"] for e in claude["permission_modes"] if e.get("is_default")]
        assert defaults == ["auto"]

    def test_no_claude_model_gates_permission_modes(self):
        """No per-model `permission_modes`: with every mode common they would
        be dead weight, and they invite re-adding a per-model `auto` gate."""
        claude = next(a for a in AGENT_CATALOG["agents"] if a["id"] == "claude")
        for model in claude["models"]:
            assert "permission_modes" not in model, model["id"]

    def test_opus_47_plus_default_to_xhigh(self):
        """Opus 4.7/4.8, Opus 5, and Fable 5 per-model `default_thinking_effort` → `xhigh`.

        Opus 5.5 and Fable 5.2 are the deliberate exceptions: Claude Code's own
        default for them is `medium`, so they carry no override and take the
        agent-level `high`.
        """
        claude = next(a for a in AGENT_CATALOG["agents"] if a["id"] == "claude")
        for model in claude["models"]:
            model_id = model["id"]
            is_opus_47_plus = (
                model_id.startswith("claude-opus-4-7")
                or model_id.startswith("claude-opus-4-8")
                or (
                    model_id.startswith("claude-opus-5")
                    and not model_id.startswith("claude-opus-5-5")
                )
            )
            # Fable 5 is the deepest-reasoning tier, so it shares the xhigh
            # baseline with Opus 4.7+. Exact id: Fable 5.2 defaults to medium.
            is_fable_5 = model_id == "claude-fable-5"
            should_default_xhigh = is_opus_47_plus or is_fable_5
            override = model.get("default_thinking_effort")
            if should_default_xhigh:
                assert override == "xhigh", (
                    f"{model_id} should override default_thinking_effort to xhigh"
                )
            else:
                assert override is None, (
                    f"{model_id} must NOT carry a default_thinking_effort override"
                )

    def test_codex_picker_drops_models_codex_retired(self):
        """gpt-5.4 and gpt-5.4-mini are gone from codex's bundled models.json
        (hidden in 0.153.0, absent from 0.160.0), so the picker no longer offers
        them; gpt-5.5 stays the default."""
        codex = next(a for a in AGENT_CATALOG["agents"] if a["id"] == "codex")
        model_ids = [m["id"] for m in codex["models"]]
        assert "gpt-5.4" not in model_ids
        assert "gpt-5.4-mini" not in model_ids
        defaults = [m["id"] for m in codex["models"] if m.get("is_default")]
        assert defaults == ["gpt-5.5"]


class TestDerivedConstants:
    """The daemon imports these for structural validation — keep them honest."""

    def test_etag_is_sha256_of_json(self):
        assert (
            AGENT_CATALOG_ETAG
            == hashlib.sha256(AGENT_CATALOG_JSON.encode("utf-8")).hexdigest()
        )

    def test_json_round_trips_catalog(self):
        assert json.loads(AGENT_CATALOG_JSON) == AGENT_CATALOG

    def test_permission_modes_per_agent(self):
        # `auto` is part of Claude's superset (gated to Sonnet 4.6+ / Opus 4.7+
        # via per-model allowlists — the daemon doesn't know about the gating,
        # it just validates against this superset).
        assert PERMISSION_MODES["claude"] == {
            "default",
            "auto",
            "acceptEdits",
            "plan",
            "bypassPermissions",
        }
        assert PERMISSION_MODES["codex"] == {"default", "bypassPermissions"}
        # OpenCode has no permission_modes block in v1 — it must be absent, not
        # an empty set, so daemon validation can distinguish "agent has no
        # permission_mode knob" from "agent has knob but value is unknown".
        assert "opencode" not in PERMISSION_MODES

    def test_thinking_efforts_union_includes_xhigh(self):
        assert "xhigh" in THINKING_EFFORTS
        assert {"off", "low", "medium", "high", "max"}.issubset(THINKING_EFFORTS)

    def test_reasoning_efforts_match_codex_enum(self):
        # What the daemon accepts: the four every model offers, plus the
        # model-specific max and ultra.
        assert REASONING_EFFORTS == {"low", "medium", "high", "xhigh", "max", "ultra"}


class TestCodexModelSpecificEfforts:
    """max and ultra: per model, behind a CLI version, unseen by old clients."""

    @staticmethod
    def _codex() -> dict:
        return next(a for a in AGENT_CATALOG["agents"] if a["id"] == "codex")

    def test_served_common_list_is_what_released_clients_show(self):
        # Released web, desktop and mobile builds show every `reasoning_efforts`
        # entry on every model, so the model-specific ones must not be in it.
        ids = [e["id"] for e in self._codex()["reasoning_efforts"]]
        assert ids == ["low", "medium", "high", "xhigh"]
        assert not any(e.get("opt_in") for e in self._codex()["reasoning_efforts"])

    def test_opt_in_list_is_gated(self):
        extra = self._codex()["opt_in_reasoning_efforts"]
        assert [e["id"] for e in extra] == ["max", "ultra"]
        for entry in extra:
            assert entry["opt_in"] is True
            assert entry["min_cli_version"] == "1.10.8"

    def test_per_model_opt_ins_follow_codex_models_json(self):
        # codex rust-v0.175.0 models.json `supported_reasoning_levels`.
        per_model = {
            m["id"]: m.get("reasoning_efforts") for m in self._codex()["models"]
        }
        assert per_model == {
            "gpt-5.5": None,
            "gpt-6.2-sol": ["max", "ultra"],
            "gpt-6.2-astra": ["max", "ultra"],
            "gpt-6.1-terra": ["max", "ultra"],
            "gpt-6-luna": ["max"],
            "gpt-5.6-sol": ["max", "ultra"],
            "gpt-5.6-terra": ["max", "ultra"],
            "gpt-5.6-luna": ["max"],
        }

    def test_every_per_model_opt_in_names_a_known_entry(self):
        known = {e["id"] for e in self._codex()["opt_in_reasoning_efforts"]}
        for model in self._codex()["models"]:
            assert set(model.get("reasoning_efforts") or []) <= known, model["id"]

    def test_lookup_finds_only_model_specific_efforts(self):
        entry = opt_in_reasoning_effort("codex", "max")
        assert entry is not None and entry["min_cli_version"] == "1.10.8"
        assert opt_in_reasoning_effort("codex", "xhigh") is None
        assert opt_in_reasoning_effort("claude", "max") is None


class TestCliVersionAtLeast:
    def test_compares_as_numbers_not_text(self):
        assert not cli_version_at_least("1.9.9", "1.10.8")
        assert not cli_version_at_least("1.10.4", "1.10.8")
        assert not cli_version_at_least("1.10.7", "1.10.8")
        assert cli_version_at_least("1.10.8", "1.10.8")
        assert cli_version_at_least("1.10.10", "1.10.8")
        assert cli_version_at_least("2.0", "1.10.8")
        assert cli_version_at_least("1.10.8rc1", "1.10.8")

    def test_unknown_version_is_never_new_enough(self):
        assert not cli_version_at_least(None, "1.10.8")
        assert not cli_version_at_least("", "1.10.8")
        assert not cli_version_at_least("dev", "1.10.8")


class TestAgentCatalogEndpoint:
    """GET /api/v1/agent-catalog — public-cache-safe with ETag conditional GET."""

    def test_returns_200_with_catalog_and_etag(self, authenticated_client):
        response = authenticated_client.get("/api/v1/agent-catalog")
        assert response.status_code == 200
        # Body is the pre-serialized JSON, byte-identical with the constant.
        assert response.json() == AGENT_CATALOG
        assert response.headers["etag"] == AGENT_CATALOG_ETAG

    def test_matching_if_none_match_returns_304(self, authenticated_client):
        response = authenticated_client.get(
            "/api/v1/agent-catalog",
            headers={"If-None-Match": AGENT_CATALOG_ETAG},
        )
        assert response.status_code == 304
        assert response.content == b""

    def test_non_matching_if_none_match_returns_full_body(self, authenticated_client):
        response = authenticated_client.get(
            "/api/v1/agent-catalog",
            headers={"If-None-Match": "deadbeef"},
        )
        assert response.status_code == 200
        assert response.json() == AGENT_CATALOG
