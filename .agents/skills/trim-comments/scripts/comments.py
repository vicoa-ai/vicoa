#!/usr/bin/env python3
import argparse
import re
import subprocess
import sys
from pathlib import Path

SLASH_SUFFIXES = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".dart", ".css", ".swift", ".kt")
HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")
DOCSTRING_OPEN = re.compile(r"^[rRbBuU]{0,2}(\"\"\"|''')")


def git(*args: str) -> str:
    return subprocess.run(["git", *args], capture_output=True, text=True, check=True).stdout


def repo_root() -> Path:
    return Path(git("rev-parse", "--show-toplevel").strip())


def language(path: str) -> str | None:
    if path.endswith(".py"):
        return "py"
    if path.endswith(SLASH_SUFFIXES):
        return "slash"
    return None


def comment_line_numbers(text: str, lang: str) -> set[int]:
    found: set[int] = set()
    closing: str | None = None
    previous_code = ""
    for number, line in enumerate(text.splitlines(), start=1):
        stripped = line.strip()
        if closing:
            found.add(number)
            if closing in stripped:
                closing = None
            continue
        if lang == "py":
            if stripped.startswith("#"):
                found.add(number)
                continue
            opened = DOCSTRING_OPEN.match(stripped)
            if opened and (not previous_code or previous_code.endswith(":")):
                found.add(number)
                if stripped.count(opened.group(1)) == 1:
                    closing = opened.group(1)
                continue
        elif stripped.startswith("//"):
            found.add(number)
            continue
        elif stripped.startswith(("/*", "{/*")):
            found.add(number)
            if "*/" not in stripped:
                closing = "*/"
            continue
        if stripped:
            previous_code = stripped
    return found


def changed_lines(diff: str) -> dict[tuple[str | None, str | None], tuple[set[int], set[int]]]:
    files: dict[tuple[str | None, str | None], tuple[set[int], set[int]]] = {}
    old_path: str | None = None
    key: tuple[str | None, str | None] | None = None
    for line in diff.splitlines():
        if line.startswith("--- "):
            old_path = line[6:] if line.startswith("--- a/") else None
        elif line.startswith("+++ "):
            new_path = line[6:] if line.startswith("+++ b/") else None
            key = (old_path, new_path)
            files[key] = (set(), set())
        elif key and (match := HUNK.match(line)):
            old_start, old_count = int(match.group(1)), int(match.group(2) or "1")
            new_start, new_count = int(match.group(3)), int(match.group(4) or "1")
            files[key][0].update(range(old_start, old_start + old_count))
            files[key][1].update(range(new_start, new_start + new_count))
    return files


def runs(numbers: list[int]) -> list[list[int]]:
    blocks: list[list[int]] = []
    for number in numbers:
        if blocks and number == blocks[-1][-1] + 1:
            blocks[-1].append(number)
        else:
            blocks.append([number])
    return blocks


def comments_rule(root: Path) -> str:
    text = (root / "AGENTS.md").read_text()
    start = text.find("- **Comments**")
    if start < 0:
        return "(no Comments rule found in AGENTS.md)"
    end = text.find("\n- **", start + 1)
    return text[start : end if end > 0 else None].strip()


def read(root: Path, path: str, ref: str | None) -> str:
    return git("show", f"{ref}:{path}") if ref else (root / path).read_text()


def cmd_list(base: str, head: str | None) -> int:
    root = repo_root()
    merge_base = git("merge-base", base, head or "HEAD").strip()
    diff = git("diff", "-U0", "--no-color", merge_base, *([head] if head else []))
    print(comments_rule(root))
    print()
    total = 0
    for (_, path), (_, added) in sorted(changed_lines(diff).items(), key=lambda item: item[0][1] or ""):
        lang = language(path) if path else None
        if not path or not lang:
            continue
        text = read(root, path, head)
        lines = text.splitlines()
        comments = sorted(comment_line_numbers(text, lang) & added)
        for block in runs(comments):
            where = f"{block[0]}-{block[-1]}" if len(block) > 1 else f"{block[0]}"
            print(f"{path}:{where}")
            for number in block:
                print(f"    {lines[number - 1]}")
        total += len(comments)
    print(f"\n{total} added comment or docstring lines (whole lines only; read the diff for comments after code).")
    return 0


def cmd_check(against: str) -> int:
    root = repo_root()
    diff = git("diff", "-U0", "--no-color", against)
    problems: list[str] = []
    for (old_path, new_path), (removed, added) in changed_lines(diff).items():
        for path, numbers, ref, sign in ((old_path, removed, against, "-"), (new_path, added, None, "+")):
            if not path or not numbers:
                continue
            lang = language(path)
            text = read(root, path, ref)
            lines = text.splitlines()
            comments = comment_line_numbers(text, lang) if lang else set()
            for number in sorted(numbers):
                line = lines[number - 1] if number <= len(lines) else ""
                if line.strip() and number not in comments:
                    problems.append(f"{sign} {path}:{number}: {line.strip()}")
    for problem in problems:
        print(problem)
    print(f"{len(problems)} changed lines that are not comments or blank (against {against}).")
    return 1 if problems else 0


def main() -> int:
    parser = argparse.ArgumentParser(description="List the comments a change adds; check that a trim touched only comments.")
    sub = parser.add_subparsers(dest="command", required=True)
    listing = sub.add_parser("list", help="the Comments rule, then each block of comments the change adds")
    listing.add_argument("--base", default="origin/main", help="compare from the merge base with this ref")
    listing.add_argument("--head", help="a commit to read instead of the working tree")
    checking = sub.add_parser("check", help="every changed line that is not a comment or blank; exit 1 if any")
    checking.add_argument("--against", default="HEAD", help="the commit before the trim")
    args = parser.parse_args()
    if args.command == "list":
        return cmd_list(args.base, args.head)
    return cmd_check(args.against)


if __name__ == "__main__":
    sys.exit(main())
