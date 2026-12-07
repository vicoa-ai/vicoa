# Feature notes

One file per feature, `<slug>.md`, in a user's words. Notes are optional, and
there is no up-front catalog. Read one only for a feature the change touches; the
notes are never a suite to run.

The author of a change writes one while driving a feature for the change's own
check, when finding the way took real work (a precondition, a selector, a wrong
surface), and commits it with the change. A verifier never edits a note: it says
in its verdict's `notes:` line when a note was wrong or missing, and the next
change that touches the feature fixes it.

A note says how to reach a feature and where to look. What counts as right is the
change's contract, never the note. If the product disagrees with the note, find
out which is wrong: a stale note gets fixed; a broken product is a bug to report,
never a note rewritten to match it.

## Format

```markdown
# <Feature, as a user names it>

Lanes: web, ios

## Path
1. <what the user does> -> <what they see>

## Preconditions
<accounts, seeded rows, flags, the platform>

## Evidence
<the assertion for each step, and the second, read-only view (a row, an API read)>

## Gotchas
- <a trap and its way around, or a wrong state seen before, with the date it was seen>
```
