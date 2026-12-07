# Shared with me (mobile Home)

Lanes: ios

## Path
1. Sign in as the person things were shared with -> Home ends with a "Shared with me" section, after your own sessions:
   each shared project (folder icon with the owner's initial) with its sessions, then sessions shared on their own under
   the owner's name and picture.
2. Filter icon (top bar) -> Display -> Machines -> your machines become sections; "Shared with me" stays last, outside them
   (shared rows carry no machine).
3. Tap a card of a session shared for reading -> the chat opens with "You can view this session. Only its owner and
   editors can send messages." where the composer would be.
4. Tap the header of a project shared for its tasks only -> the Tasks tab opens with its project filter on that project.

## Preconditions
- `--auth supabase` (the app signs in only that way) and `account.sh` before signing in.
- Nobody else can sign in, so the owner is an invented `users` row written by a seed, with `projects`,
  `project_grants` (scopes `["tasks","sessions"]`, or `["tasks"]` for a board-only share), `agent_instances` and a
  `user_instance_access` row (READ or WRITE) for a session shared on its own. The receiver is the verification account's
  `users` row, found by email.
- Seeds run with a clean environment: `VERIFY_SUPABASE_EMAIL` is not visible to them. Hand it over through a file in the
  state dir (mode 700), never as an argument.

## Evidence
- Step 1: the tree lists "Shared with me", then the project and owner headers, then their cards; your own cards come
  before it. `GET /api/v1/agent-instances?scope=shared` in `backend.log`.
- Owner-side changes (archive, rename) are row writes too: the receiver's list catches up on the 30 s shared-list poll,
  a lone `GET ...?scope=shared` in `backend.log` with no full refresh around it. Set Status = Active first, so an archived
  row leaves the tree instead of dimming.

## Gotchas
- A full swipe left on one of *your own* cards opens "Delete Session"; press Cancel. Shared cards have no swipe actions.
- A long press on a shared card opens no menu; releasing it opens the chat (seen 2026-12-07).
- The Tasks tab loads on its first open and on pull: tasks seeded after it first loaded need a pull to show.
