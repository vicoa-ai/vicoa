from argparse import Namespace

from vicoa.commands.instance import _apply_profile_defaults

REVIEWER = {
    "id": "p1",
    "agent": "claude",
    "config": {
        "agent": "claude",
        "model": "claude-opus-5-6",
        "thinking_effort": "max",
        "permission_mode": "plan",
    },
    "default_machine_id": "m1",
}


def _flags(**given: str) -> Namespace:
    unset = dict.fromkeys(
        ("agent", "model", "effort", "permission_mode", "opencode_mode", "machine")
    )
    return Namespace(**{**unset, **given})


def test_the_profile_fills_what_was_not_given() -> None:
    args = _flags(effort="low")

    _apply_profile_defaults(args, REVIEWER)

    assert (args.agent, args.model, args.effort) == ("claude", "claude-opus-5-6", "low")
    assert (args.permission_mode, args.machine) == ("plan", "m1")


def test_on_another_agent_only_its_model_and_effort_stay_behind() -> None:
    args = _flags(agent="codex")

    _apply_profile_defaults(args, REVIEWER)

    assert args.agent == "codex"
    assert (args.model, args.effort) == (None, None)
    assert (args.permission_mode, args.machine) == ("plan", "m1")
