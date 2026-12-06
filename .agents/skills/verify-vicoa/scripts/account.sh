#!/usr/bin/env bash
# Give a stack-preview started with `--auth supabase` the verification account,
# so the mobile app (which signs in only with Supabase) can sign in to it.
#
#   account.sh [--repo DIR]          # sign in, and make sure the preview has its users row
#   account.sh token [--repo DIR]    # an access token for it (valid an hour), for API calls
#
# Needs VERIFY_SUPABASE_EMAIL and VERIFY_SUPABASE_PASSWORD in the environment:
# a test account on the hosted project, never a real person's.
#
# On a first sign-in the backend creates the users row only after asking the
# identity provider whether the account still exists, which takes the hosted
# project's service key; a preview never holds that key, so the sign-in gets 503s.
# This signs in the way the app does (password grant with the anon key) and writes
# the row the backend would have written, with the account's own id, through the
# backend's ensure_local_user. Run it after `up` and before signing in in the app;
# a fresh database needs it again.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SP="$SCRIPT_DIR/../../stack-preview/scripts/stack-preview.sh"

die() { echo "account.sh: $*" >&2; exit 1; }

CMD=ensure REPO=""
while [ $# -gt 0 ]; do
  case $1 in
    --repo) REPO=${2:?--repo needs a directory}; shift 2 ;;
    ensure | token) CMD=$1; shift ;;
    -h | --help) sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument $1" ;;
  esac
done
[ -n "$REPO" ] || REPO=$(git rev-parse --show-toplevel)
REPO=$(cd "$REPO" && pwd -P)

eval "$("$SP" env --repo "$REPO")"
[ -f "$PREVIEW_STATE/supabase.env" ] || die "this preview was not started with --auth supabase"
# shellcheck disable=SC1091
. "$PREVIEW_STATE/supabase.env"
[ -n "${VERIFY_SUPABASE_EMAIL:-}" ] && [ -n "${VERIFY_SUPABASE_PASSWORD:-}" ] ||
  die "set VERIFY_SUPABASE_EMAIL and VERIFY_SUPABASE_PASSWORD (the verification account)"

DIR="$PREVIEW_STATE/verify-account"
mkdir -p "$DIR"
chmod 700 "$DIR"
# The session holds a live token: never left behind.
trap 'rm -f "$DIR/session.json" "$DIR/seed_user.py"' EXIT

# Writes $DIR/session.json (mode 600, removed on exit): the account's id and email and an access token.
sign_in() {
  (
    umask 077
    SUPABASE_URL="$SUPABASE_URL" SUPABASE_ANON_KEY="$SUPABASE_ANON_KEY" python3 -I -c '
import json, os, sys, urllib.error, urllib.request
request = urllib.request.Request(
    os.environ["SUPABASE_URL"].rstrip("/") + "/auth/v1/token?grant_type=password",
    json.dumps({"email": os.environ["VERIFY_SUPABASE_EMAIL"],
                "password": os.environ["VERIFY_SUPABASE_PASSWORD"]}).encode(),
    method="POST",
    headers={"apikey": os.environ["SUPABASE_ANON_KEY"], "Content-Type": "application/json"},
)
try:
    with urllib.request.urlopen(request, timeout=20) as response:
        session = json.load(response)
except urllib.error.HTTPError as error:
    sys.exit("sign-in refused: HTTP %d %s" % (error.code, error.read()[:200].decode(errors="replace")))
json.dump({"id": session["user"]["id"], "email": session["user"]["email"],
           "access_token": session["access_token"]}, sys.stdout)
' >"$DIR/session.json"
  ) || { rm -f "$DIR/session.json"; die "could not sign in to $SUPABASE_URL"; }
}

field() { python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$DIR/session.json" "$1"; }

case $CMD in
  token)
    sign_in
    field access_token
    ;;
  ensure)
    sign_in
    seed="$DIR/seed_user.py"
    (
      umask 077
      cat >"$seed" <<EOF
import os
from uuid import UUID

import shared.database.agent_profile_models  # noqa: F401
from shared.database.users import ensure_local_user
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

with Session(create_engine(os.environ["DATABASE_URL"])) as db:
    user, created = ensure_local_user(db, UUID("$(field id)"), "$(field email)")
    print(user.id, "created" if created else "already there")
EOF
    )
    out=$("$SP" seed "$seed" --repo "$REPO") || { rm -f "$seed"; die "could not write the users row"; }
    rm -f "$seed"
    echo "account.sh: users row $out"
    ;;
esac
