#!/usr/bin/env bash
# Run a checkout's own `vicoa` CLI against that checkout's running stack-preview,
# as the preview's owner account, with a throwaway HOME (your ~/.vicoa is never
# read or written).
#
#   cli.sh [--repo DIR] ARGS...                  # e.g. cli.sh task ls --json
#   cli.sh --repo DIR --client OLD ARGS...       # the CLI of another checkout (a release
#                                                # tag's worktree) against DIR's preview
#
# The first call mints an agent API key for the owner (POST /api/v1/auth/api-keys)
# and keeps it in the preview's state dir until the next `up`; `down --purge` removes it.
# The CLI talks to the agent-facing server ($PREVIEW_SERVER), as it does in
# production; read what it wrote back through the user API ($PREVIEW_BACKEND).
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SP="$SCRIPT_DIR/../../stack-preview/scripts/stack-preview.sh"

REPO="" CLIENT=""
while [ $# -gt 0 ]; do
  case $1 in
    --repo) REPO=${2:?--repo needs a directory}; shift 2 ;;
    --client) CLIENT=${2:?--client needs a directory}; shift 2 ;;
    *) break ;;
  esac
done
[ -n "$REPO" ] || REPO=$(git rev-parse --show-toplevel)
REPO=$(cd "$REPO" && pwd -P)
CLIENT=$(cd "${CLIENT:-$REPO}" && pwd -P)
[ -f "$CLIENT/backend/src/vicoa/cli.py" ] || { echo "cli.sh: $CLIENT has no backend/src/vicoa/cli.py" >&2; exit 1; }

eval "$("$SP" env --repo "$REPO")"
DIR="$PREVIEW_STATE/verify-cli"
mkdir -p "$DIR/home" "$DIR/run"
chmod 700 "$DIR"

# A key belongs to one database: mint again when `up` migrated a new one since.
if [ ! -s "$DIR/api_key" ] || [ "$PREVIEW_STATE/migrate.log" -nt "$DIR/api_key" ]; then
  token=$("$SP" token owner --repo "$REPO")
  (
    umask 077
    curl -sf -X POST "$PREVIEW_BACKEND/api/v1/auth/api-keys" \
      -H "Authorization: Bearer $token" -H 'content-type: application/json' \
      -d '{"name":"verify-vicoa"}' |
      "$PREVIEW_PYTHON" -c 'import json, sys; print(json.load(sys.stdin)["api_key"])' >"$DIR/api_key"
  ) || { rm -f "$DIR/api_key"; echo "cli.sh: could not mint an API key on $PREVIEW_BACKEND" >&2; exit 1; }
fi

# An empty directory with no .env, the checkout's source first on the path.
cd "$DIR/run"
exec env -i HOME="$DIR/home" PATH=/usr/bin:/bin LANG="${LANG:-en_US.UTF-8}" \
  PYTHONPATH="$CLIENT/backend/src" \
  VICOA_API_KEY="$(cat "$DIR/api_key")" VICOA_API_URL="$PREVIEW_SERVER" \
  "$PREVIEW_PYTHON" -m vicoa.cli "$@"
