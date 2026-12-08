#!/usr/bin/env python3
"""Per-file ratchet for ruff rules the codebase already breaks in many places.

Each counter is a set of ruff rules, counted per non-test file. A file may not
exceed the count checked in to ratchet_baseline.json (a new file starts at
zero), and a file that has improved must lower its entry so the gain sticks.

A line marked `# noqa: <RULE> - <why>` is a deliberate exception and is not
counted. Because the rules are not enabled in ruff (pyproject lists them as
`external`), ruff cannot tell when such a marker has gone stale, so this script
does: a marker on a line where its rule no longer fires fails, and so does a
marker that gives no reason.

    python scripts/check_ratchet.py            # check
    python scripts/check_ratchet.py --update   # lower the baseline to today's counts

`--update` never raises an entry; a counter with no entry yet starts at today's
counts. Exit code 0 = clean, 1 = violation.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
import tokenize
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
BASELINE_PATH = Path(__file__).with_name("ratchet_baseline.json")


@dataclass(frozen=True)
class Counter:
    key: str
    rules: tuple[str, ...]
    fix: str


COUNTERS = (
    Counter(
        key="swallowed-errors",
        rules=("S110", "BLE001"),
        fix=(
            "A catch-all hides the error. In order of preference: catch the exception you "
            "expect and handle it; at a boundary that must survive any failure (a loop, a "
            "request, a cleanup), keep the catch-all but log with logger.exception(...) so "
            "the traceback reaches the logs; only where even that is wrong, mark the line "
            "`# noqa: BLE001 - <why>` (and S110 if the handler just passes)."
        ),
    ),
)
RULES = tuple(rule for c in COUNTERS for rule in c.rules)

# A noqa marker: the codes it names, then whatever follows them (the reason).
NOQA = re.compile(
    r"#\s*noqa:\s*(?P<codes>[A-Z]+[0-9]+(?:[\s,]+[A-Z]+[0-9]+)*)(?P<rest>.*)"
)


@dataclass
class Found:
    # counter key -> file -> unmarked lines (one count per line, however many rules fire there)
    unmarked: dict[str, dict[str, set[int]]]
    # problems with markers, as "file:line: message"
    markers: list[str] = field(default_factory=list)


def _is_test(rel: str) -> bool:
    parts = rel.split("/")
    name = parts[-1]
    return "tests" in parts or name.startswith("test_") or name == "conftest.py"


def _ruff(*args: str) -> str:
    return subprocess.run(
        ["ruff", "check", ".", *args],
        cwd=BACKEND_ROOT,
        capture_output=True,
        text=True,
        check=True,
    ).stdout


def _markers(path: Path) -> dict[int, tuple[set[str], str]]:
    """Line -> (counted rules a noqa marker on it names, the text after the codes)."""
    found: dict[int, tuple[set[str], str]] = {}
    with path.open("rb") as source:
        tokens = list(tokenize.tokenize(source.readline))
    for token in tokens:
        match = NOQA.search(token.string) if token.type == tokenize.COMMENT else None
        if not match:
            continue
        row = token.start[0]
        named = set(re.split(r"[\s,]+", match["codes"].strip())) & set(RULES)
        if named:
            found[row] = (named, match["rest"].strip(" \t-—–:;,#"))
    return found


def scan() -> Found:
    rule_to_counter = {rule: c.key for c in COUNTERS for rule in c.rules}
    # Every place the rules fire, ignoring every suppression: markers are matched
    # below, line by line, so a file-wide noqa or a per-file ignore hides nothing.
    diagnostics = json.loads(
        _ruff(
            "--select",
            ",".join(RULES),
            "--ignore-noqa",
            "--config",
            "lint.per-file-ignores = {}",
            "--output-format",
            "json",
            "--exit-zero",
        )
    )
    fires: dict[str, dict[int, set[str]]] = defaultdict(lambda: defaultdict(set))
    for diagnostic in diagnostics:
        rel = (
            Path(diagnostic["filename"]).resolve().relative_to(BACKEND_ROOT).as_posix()
        )
        fires[rel][diagnostic["noqa_row"]].add(diagnostic["code"])

    found = Found(unmarked={c.key: defaultdict(set) for c in COUNTERS})
    for name in _ruff("--show-files").splitlines():
        path = Path(name.strip())
        if path.suffix != ".py":
            continue
        rel = path.resolve().relative_to(BACKEND_ROOT).as_posix()
        markers = _markers(path)
        for row, (named, reason) in sorted(markers.items()):
            for rule in sorted(named - fires[rel][row]):
                found.markers.append(
                    f"{rel}:{row}: `# noqa: {rule}` marks a line where {rule} no longer "
                    "fires. Delete the marker; keep the reason as a plain comment if it "
                    "still helps."
                )
            if not reason:
                found.markers.append(
                    f"{rel}:{row}: `# noqa: {', '.join(sorted(named))}` gives no reason. "
                    "Say after the codes why this catch-all is right, e.g. "
                    "`# noqa: BLE001 - a failed probe must never block a spawn`."
                )
        if _is_test(rel):
            continue
        for row, codes in fires[rel].items():
            marked = markers.get(row, (set(), ""))[0]
            for code in codes - marked:
                found.unmarked[rule_to_counter[code]][rel].add(row)
    return found


def update(found: Found, baseline: dict[str, dict[str, int]]) -> int:
    raised: list[str] = []
    for counter in COUNTERS:
        current = {rel: len(rows) for rel, rows in found.unmarked[counter.key].items()}
        allowed = baseline.get(counter.key)
        if allowed is not None:
            for rel, count in current.items():
                limit = allowed.get(rel, 0)
                if count > limit:
                    raised.append(f"{rel}: {counter.key} {count}, baseline {limit}")
                    current[rel] = limit
        baseline[counter.key] = {rel: n for rel, n in sorted(current.items()) if n > 0}
    BASELINE_PATH.write_text(json.dumps(baseline, indent=2) + "\n", encoding="utf-8")
    if raised:
        print(
            "--update lowers a baseline, it never raises one. These files are over it; fix the code:"
        )
        for line in raised:
            print(f"  {line}")
        return 1
    print(f"Updated {BASELINE_PATH.name}.")
    return 0


def check(found: Found, baseline: dict[str, dict[str, int]]) -> int:
    errors: list[str] = []
    stale: list[str] = []
    for counter in COUNTERS:
        allowed = baseline.get(counter.key, {})
        for rel, rows in sorted(found.unmarked[counter.key].items()):
            limit = allowed.get(rel, 0)
            if len(rows) > limit:
                lines = ", ".join(str(r) for r in sorted(rows))
                errors.append(
                    f"{rel}: {len(rows)} {counter.key} ({'/'.join(counter.rules)}, baseline {limit}), "
                    f"lines {lines}\n    {counter.fix}"
                )
        for rel, limit in sorted(allowed.items()):
            count = len(found.unmarked[counter.key].get(rel, set()))
            if count < limit:
                stale.append(f"{rel}: {counter.key} is {count}, baseline {limit}")

    if errors:
        print(
            "Ratchet check FAILED: new occurrences of patterns this codebase is removing.\n"
        )
        for error in errors:
            print(f"  - {error}")
        print(
            f"\nFix the code. The per-file counts in scripts/{BASELINE_PATH.name} only go down."
        )
    if found.markers:
        print("\nRatchet check FAILED: suppression markers to fix.\n")
        for line in found.markers:
            print(f"  - {line}")
    if stale:
        print(
            "\nRatchet check FAILED: fewer occurrences than the baseline allows. "
            "Lock the gain in with `python scripts/check_ratchet.py --update`:\n"
        )
        for line in stale:
            print(f"  - {line}")
    if errors or found.markers or stale:
        return 1
    print("Ratchet check passed.")
    return 0


def main() -> int:
    baseline = (
        json.loads(BASELINE_PATH.read_text(encoding="utf-8"))
        if BASELINE_PATH.exists()
        else {}
    )
    found = scan()
    if "--update" in sys.argv[1:]:
        return update(found, baseline)
    return check(found, baseline)


if __name__ == "__main__":
    sys.exit(main())
