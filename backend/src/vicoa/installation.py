"""How this copy of ``vicoa`` was installed, and so what upgrades it."""

from __future__ import annotations

import os
import sys
from dataclasses import dataclass
from importlib.metadata import PackageNotFoundError, distribution
from pathlib import Path
from typing import Literal

InstallMethod = Literal[
    "script",  # install.sh / install.ps1
    "npm",
    "pnpm",
    "bun",
    "npx",  # a one-off copy in npx's cache
    "uv",
    "pipx",
    "pip",
    "desktop",  # the CLI inside the desktop app, which the app updates
    "source",  # a checkout, or a package built from one
    "unknown",
]

INSTALL_SH = "curl -fsSL https://vicoa.ai/install.sh | sh"
INSTALL_PS1 = "irm https://vicoa.ai/install.ps1 | iex"


@dataclass(frozen=True)
class Installation:
    method: InstallMethod
    executable: Path
    # The global node_modules folder an npm install lives in.
    node_modules: Path | None = None

    @property
    def npm_needs_root(self) -> bool:
        """npm can't replace this copy as the current user (Linux's own Node.js
        keeps global packages in root's /usr/local/lib)."""
        if self.method != "npm" or self.node_modules is None or os.name == "nt":
            return False
        return not all(
            os.access(folder, os.W_OK)
            for folder in (self.node_modules, self.node_modules / "@vicoa")
        )


def _from_frozen_path(executable: Path) -> Installation:
    parts = executable.parts
    if "node_modules" in parts:
        method: InstallMethod = "npm"
        if "_npx" in parts:
            method = "npx"
        elif ".pnpm" in parts or "pnpm" in parts:
            method = "pnpm"
        elif ".bun" in parts:
            method = "bun"
        node_modules = Path(*parts[: parts.index("node_modules") + 1])
        return Installation(method, executable, node_modules)

    # script:  <root>/runtime/<version>/vicoa
    # desktop: <app>/Contents/Resources/daemon/vicoa, or <userData>/daemon/<version>/vicoa
    folder = executable.parent
    if folder.parent.name == "runtime":
        return Installation("script", executable)
    if folder.parent.name == "daemon" or (
        folder.name == "daemon" and folder.parent.name.lower() == "resources"
    ):
        return Installation("desktop", executable)
    return Installation("unknown", executable)


def _from_python_environment(executable: Path, prefix: Path) -> Installation:
    try:
        direct_url = distribution("vicoa").read_text("direct_url.json")
    except PackageNotFoundError:
        return Installation("source", executable)
    if direct_url is not None:
        return Installation("source", executable)
    if (prefix / "uv-receipt.toml").is_file():
        return Installation("uv", executable)
    if (prefix / "pipx_metadata.json").is_file():
        return Installation("pipx", executable)
    return Installation("pip", executable)


def current_installation() -> Installation:
    if getattr(sys, "frozen", False):
        # Resolved, because the desktop app registers its own CLI as a symlink
        # under ~/.vicoa/runtime, where install.sh keeps real folders.
        return _from_frozen_path(Path(os.path.realpath(sys.executable)))
    return _from_python_environment(Path(sys.executable), Path(sys.prefix))


def upgrade_command(installation: Installation) -> str | None:
    """The command that upgrades this copy, or ``None`` when there isn't one to
    suggest: the desktop app updates its own, and a checkout has git."""
    match installation.method:
        case "npm" if installation.npm_needs_root:
            return INSTALL_SH
        case "npm":
            return "npm install -g @vicoa/cli@latest"
        case "pnpm":
            return "pnpm add -g @vicoa/cli@latest"
        case "bun":
            return "bun install -g @vicoa/cli@latest"
        case "npx":
            return "npx @vicoa/cli@latest"
        case "uv":
            return "uv tool upgrade vicoa"
        case "pipx":
            return "pipx upgrade vicoa"
        case "pip":
            return f"{installation.executable} -m pip install --upgrade vicoa"
        case "desktop" | "source":
            return None
        case "script" | "unknown":
            return INSTALL_PS1 if os.name == "nt" else INSTALL_SH
