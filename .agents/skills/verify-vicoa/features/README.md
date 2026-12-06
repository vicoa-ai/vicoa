# Feature notes

One file per feature, `<slug>.md`, in a user's words. A note is written the first
time a change needs it, by whoever verifies that change, and corrected whenever
a run learns something (a gotcha, a selector, a precondition). There is no
up-front catalog: a feature nobody has changed has no note.

Read the note before you drive the feature. If the product disagrees with the
note, find out which is wrong: a stale note is fixed in the same change; a broken
product is a bug to report, never a note rewritten to match it.

## Format

```markdown
# <Feature, as a user names it>

Lanes: web, ios

## Path
1. <what the user does> -> <what they see>

## Right state
<what counts as working, and the wrong states seen before>

## Preconditions
<accounts, seeded rows, flags, the platform>

## Evidence
<the assertion for each step, and the second, read-only view (a row, an API read)>

## Gotchas
- <a trap and its way around, with the date it was seen>
```
