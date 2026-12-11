---
name: trim-comments
description: Before opening a PR, have someone other than the author judge every comment and docstring the change adds against the Comments rule in AGENTS.md, delete or shorten the ones that fail it, and check that the trim touched nothing but comments. Use when a change is ready for review, when asked to trim or review the comments in a diff, or as an independent reviewer of another session's commit.
---

# trim-comments

The author of a change is the worst judge of its comments: each one made sense
while it was being written. This skill has someone else judge them against the
Comments rule in the repo's `AGENTS.md` (House rules), then the author applies
the verdicts. The scope is what the change adds; comments already on `main`
are left alone.

The script is `scripts/comments.py` in this skill's directory.

## 1. Commit, then list

Commit the change first: `list` reads tracked files only, and `check` compares
the trim with that commit.

```bash
python3 .agents/skills/trim-comments/scripts/comments.py list
python3 .agents/skills/trim-comments/scripts/comments.py list --base origin/main --head <sha>   # someone else's commit
```

It prints the Comments rule, then each block of whole-line comments and
docstrings the change adds, as `path:first-last`. A comment after code on the
same line is not listed; read the diff for those.

## 2. Someone else judges

If your harness can start a separate agent (Claude Code's Agent tool, for one),
give it the output of `list` with this brief; otherwise judge each block
yourself, reading it as if another person had written it.

> You review the comments in someone else's change; the rule is at the top of
> the list below. For each block, read the code around it and answer with one
> line: `path:lines`, then `keep`, `shorten: "<new text>"`, `delete`, or
> `code: <the change that would make it unnecessary>`. Use `code` for a comment
> that explains surprising behaviour in our own code (a rename, an extracted
> function, a test or a type would say it) and for one that states a rule no
> check enforces. Edit nothing.

## 3. Apply

- `delete` and `shorten`: edit the comment.
- `code`: make that change in this diff and delete the comment, or keep the
  comment. A rule comment stays until something enforces it.
- Overrule a verdict that removes a kind the rule keeps, or that leaves a
  reader without something no code or test says.

## 4. Check

```bash
python3 .agents/skills/trim-comments/scripts/comments.py check   # against HEAD; --against <sha> for another base
```

It prints every changed line that is not a comment or blank and exits 1 if
there is one; only the code of a `code` verdict you acted on should show. Then
run the component's checks (`make lint`, `pnpm lint`, `flutter analyze`) and the
tests near what changed: a deleted comment that sat between blank lines leaves
one the formatter rejects.
