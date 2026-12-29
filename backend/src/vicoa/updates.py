"""Whether a newer ``vicoa`` is out, asked of the registry once a day."""

from __future__ import annotations

import json
import logging
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import requests

from vicoa.installation import Installation, current_installation, upgrade_command

logger = logging.getLogger(__name__)

STATE_PATH = Path.home() / ".vicoa" / "update_check.json"
CHECK_INTERVAL_SECONDS = 24 * 60 * 60


@dataclass(frozen=True)
class Update:
    installation: Installation
    current: str
    latest: str


def parse_version(version: str) -> tuple[int, ...]:
    """Parse the numeric release portion of a version into a comparable tuple.

    Handles plain semver (``1.5.4``) and trims any pre-release/build suffix
    (``1.5.4-darwin-arm64`` -> ``(1, 5, 4)``). Returns an empty tuple when the
    string has no leading numeric components so callers can detect failure.
    """
    release = version.strip().lstrip("v").split("-", 1)[0].split("+", 1)[0]
    parts: list[int] = []
    for piece in release.split("."):
        if not piece.isdigit():
            break
        parts.append(int(piece))
    return tuple(parts)


def is_newer(candidate: str, current: str) -> bool:
    """False when either isn't a version, such as a source checkout's."""
    newer, older = parse_version(candidate), parse_version(current)
    return bool(newer and older) and newer > older


def _registry(installation: Installation) -> str:
    # A Python install upgrades from PyPI, which can be missing a release that
    # npm has; everything else comes from the @vicoa/cli npm package.
    return "pypi" if installation.method in ("uv", "pipx", "pip") else "npm"


def fetch_latest_version(installation: Installation, *, timeout: float) -> str:
    """The newest version this copy can upgrade to."""
    if _registry(installation) == "pypi":
        response = requests.get("https://pypi.org/pypi/vicoa/json", timeout=timeout)
        response.raise_for_status()
        return response.json()["info"]["version"]
    # The scoped package's slash must be percent-encoded for the
    # single-version registry endpoint.
    response = requests.get(
        "https://registry.npmjs.org/@vicoa%2Fcli/latest", timeout=timeout
    )
    response.raise_for_status()
    return response.json()["version"]


def _read_state() -> dict[str, Any]:
    try:
        state = json.loads(STATE_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return state if isinstance(state, dict) else {}


def _write_state(changes: dict[str, Any]) -> None:
    try:
        STATE_PATH.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        STATE_PATH.write_text(
            json.dumps({**_read_state(), **changes}), encoding="utf-8"
        )
    except OSError:
        # Only a cache: without it the registry is asked again next time.
        return


def _latest_version(installation: Installation) -> str | None:
    registry = _registry(installation)
    match _read_state().get(registry):
        case {"latest": str(latest), "checked_at": int() | float() as checked_at}:
            if 0 <= time.time() - checked_at < CHECK_INTERVAL_SECONDS:
                return latest
    try:
        latest = fetch_latest_version(installation, timeout=2)
    except (requests.RequestException, ValueError, KeyError):
        # Offline, or an answer that isn't the registry's.
        return None
    _write_state({registry: {"latest": latest, "checked_at": time.time()}})
    return latest


def _find_update(current: str) -> Update | None:
    installation = current_installation()
    if upgrade_command(installation) is None:
        return None
    latest = _latest_version(installation)
    if latest is None or not is_newer(latest, current):
        return None
    if _read_state().get("skipped") == latest:
        return None
    return Update(installation, current, latest)


def available_update(current: str) -> Update | None:
    """The upgrade to tell this user about, unless they chose to skip it."""
    try:
        return _find_update(current)
    except Exception:
        # Every command runs this first. A bug here must not stop them all, or
        # `vicoa upgrade` couldn't bring the fix.
        logger.debug("update check failed", exc_info=True)
        return None


def skip_version(version: str) -> None:
    _write_state({"skipped": version})


def print_notice(update: Update) -> None:
    """To stderr, so it never pollutes structured stdout (``vicoa ls --json | jq``)."""
    command = (
        "vicoa upgrade"
        if update.installation.can_upgrade_itself
        else upgrade_command(update.installation)
    )
    print(
        f"\n✨ New version available: {update.current} → {update.latest}\n"
        f"   Run: {command}\n",
        file=sys.stderr,
    )
