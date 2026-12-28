#!/usr/bin/env bash
# Run the whole Vicoa stack from a checkout and publish it at ONE public URL,
# so a branch can be reviewed from another machine or from the Vicoa app.
#
#   stack-preview.sh up [--env-file FILE] [--allow-signup] [--provider cloudflare|ngrok|local]
#                       [--auth builtin|supabase] [--viewer] [--mode web|desktop]
#                                         # prints a sign_in link that opens the dashboard
#                                         # already signed in as the owner
#   stack-preview.sh status
#   stack-preview.sh env                  # shell exports for seed scripts and curl
#   stack-preview.sh token owner|viewer   # bearer token for a seeded account (viewer: --viewer only)
#   stack-preview.sh seed FILE            # run a seed script (.py or shell) against the preview
#   stack-preview.sh check [--as owner|viewer] [--shot] [--viewport WxH] [--script FILE]
#                          [--platform darwin|win32] [--theme light|dark] [PATH...]
#                                         # sign in at the public URL in headless Chromium, visit
#                                         # the paths (or run --script) and print only what is
#                                         # broken. No screenshots unless --shot
#   stack-preview.sh run NAME -- CMD...   # start a side process (webhook forwarder, ...) that `down` stops
#   stack-preview.sh restart [backend|server|web]... [--mode web|desktop]
#                                         # pick up code changes; the public URL stays
#   stack-preview.sh down [--keep-db | --delete-db | --purge]
#                                         # stop everything. A worktree's preview also deletes
#                                         # its database container, volume and the Postgres
#                                         # image (if nothing else uses it); the main checkout
#                                         # keeps its database. --keep-db / --delete-db override
#                                         # that; --purge deletes it and the state dir
#   stack-preview.sh prune                # delete stopped preview databases whose checkout is gone
#
#   --repo DIR   checkout to preview (default: the git checkout of the current directory)
#   --auth       builtin (default, every `up` without the flag): seeded email/password
#                accounts in the preview DB.
#                supabase: only for reviewing the mobile app, which can only sign in
#                with Supabase. Signs in with a hosted Supabase project (SUPABASE_URL
#                and SUPABASE_ANON_KEY from the environment); data stays in the preview DB.
#   --provider   cloudflare (tried first by default), ngrok, or local: no tunnel; the
#                preview lives at http://<parent-dir>-<dir>.localhost:<port> on this
#                machine only, for an agent checking its own work or an iOS simulator
#                on this Mac.
#   --viewer     also seed a second person, Bea (bea@example.com), for reviewing
#                sharing and permissions. Builtin auth only. Without it the preview
#                has just the owner, Ada. Once seeded, Bea stays in that database.
#   --mode       web (default) or desktop: serve the desktop app's renderer
#                (NEXT_PUBLIC_VICOA_DESKTOP=1) instead of the web app, and have `check`
#                open it signed in, as the desktop shell would on --platform (darwin
#                by default), wired to the desktop's own daemon recorded in
#                <state>/desktop-daemon (verify-vicoa's `fake-machine.sh up NAME --local`
#                starts one). The Electron shell itself does not run. Builtin auth only.
#                `restart web --mode ...` switches a running preview; `restart web`
#                alone keeps its mode.
#
#   Postgres (Docker) -> backend + server (uvicorn) -> web (next dev)
#     -> proxy.mjs (one origin) -> cloudflared or ngrok (one public URL)
#
# Every process binds 127.0.0.1; only the tunnel is public. Python processes run
# with an empty environment from an empty directory, so no checkout `.env`
# (which may hold real credentials) is ever loaded.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
STATE_ROOT=${VICOA_PREVIEW_STATE_ROOT:-/tmp/vicoa-stack-preview}
PG_IMAGE=postgres:16-alpine
# The desktop renderer insists on a Supabase session; nothing listens here, and
# `check` plants a session for this URL.
DESKTOP_SUPABASE_URL=http://127.0.0.1:9
SERVICES="tunnel proxy server backend web"
WATCH_SECONDS=15
BASE_PATH=/usr/bin:/bin:/usr/sbin:/sbin
OWNER_EMAIL=ada@example.com
VIEWER_EMAIL=bea@example.com

UP_IN_PROGRESS=0

log() { echo "stack-preview: $*" >&2; }

die() {
  echo "stack-preview: error: $*" >&2
  if [ "$UP_IN_PROGRESS" = 1 ]; then
    UP_IN_PROGRESS=0
    log "stopping what this run started (logs stay in $STATE)"
    stop_all
  fi
  exit 1
}

# A failed `up` must not leave half a stack behind.
set -E
trap '[ "$UP_IN_PROGRESS" != 1 ] || die "command failed at line $LINENO"' ERR

usage() {
  sed -n '2,/^#   Postgres (Docker)/p' "${BASH_SOURCE[0]}" | sed '$d' | sed 's/^# \{0,1\}//'
  exit "${1:-0}"
}

# --- arguments ---------------------------------------------------------------

CMD=${1:-}
[ $# -gt 0 ] && shift
REPO="" ENV_FILE="" ALLOW_SIGNUP=0 PROVIDER="" PURGE=0 KEEP_DB=0 DELETE_DB=0 AUTH="" VIEWER=0
AS="" SHOT=0 VIEWPORT="" CHECK_SCRIPT="" MODE="" PLATFORM="" THEME=""
ARGS=()
while [ $# -gt 0 ]; do
  case $1 in
    --repo) REPO=${2:?--repo needs a directory}; shift 2 ;;
    --env-file) ENV_FILE=${2:?--env-file needs a file}; shift 2 ;;
    --allow-signup) ALLOW_SIGNUP=1; shift ;;
    --provider) PROVIDER=${2:?--provider needs cloudflare, ngrok or local}; shift 2 ;;
    --auth) AUTH=${2:?--auth needs builtin or supabase}; shift 2 ;;
    --viewer) VIEWER=1; shift ;;
    --as) AS=${2:?--as needs owner or viewer}; shift 2 ;;
    --shot) SHOT=1; shift ;;
    --viewport) VIEWPORT=${2:?--viewport needs WIDTHxHEIGHT}; shift 2 ;;
    --script) CHECK_SCRIPT=${2:?--script needs a file}; shift 2 ;;
    --mode) MODE=${2:?--mode needs web or desktop}; shift 2 ;;
    --platform) PLATFORM=${2:?--platform needs darwin or win32}; shift 2 ;;
    --theme) THEME=${2:?--theme needs light or dark}; shift 2 ;;
    --purge) PURGE=1; shift ;;
    --keep-db) KEEP_DB=1; shift ;;
    --delete-db) DELETE_DB=1; shift ;;
    -h | --help) usage ;;
    --) shift; ARGS+=("$@"); break ;;
    *) ARGS+=("$1"); shift ;;
  esac
done
case $CMD in up | status | env | token | seed | check | run | restart | down | prune | _watch) ;; -h | --help | help) usage ;; *) usage 2 ;; esac
[ "$KEEP_DB" = 1 ] && [ "$((PURGE + DELETE_DB))" -gt 0 ] &&
  die "--keep-db keeps the database and --delete-db/--purge delete it; pick one"
case $PROVIDER in "" | cloudflare | ngrok | local) ;; *) die "unknown --provider $PROVIDER (cloudflare, ngrok or local)" ;; esac
case $AUTH in "" | builtin | supabase) ;; *) die "unknown --auth $AUTH (builtin or supabase)" ;; esac
case $MODE in "" | web | desktop) ;; *) die "unknown --mode $MODE (web or desktop)" ;; esac
case $PLATFORM in "" | darwin | win32) ;; *) die "unknown --platform $PLATFORM (darwin or win32)" ;; esac
case $THEME in "" | light | dark) ;; *) die "unknown --theme $THEME (light or dark)" ;; esac

if [ -z "$REPO" ]; then
  REPO=$(git rev-parse --show-toplevel 2>/dev/null) || die "not inside a git checkout; pass --repo"
fi
REPO=$(cd "$REPO" && pwd -P)
[ -f "$REPO/backend/src/backend/main.py" ] && [ -f "$REPO/apps/web/package.json" ] ||
  die "$REPO is not a Vicoa checkout (expected backend/src/backend/main.py and apps/web)"

SLUG=$(printf '%s-%s' "$(basename "$(dirname "$REPO")")" "$(basename "$REPO")" |
  tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9-' '-')
STATE="$STATE_ROOT/$SLUG"
PG_CONTAINER="vicoa-preview-$SLUG"
DESKTOP_DAEMON="$STATE/desktop-daemon"
# The Python `up` started the preview with is kept, so later commands (seed,
# token, restart) use it without VICOA_PREVIEW_PYTHON being set again.
PY=${VICOA_PREVIEW_PYTHON:-$(cat "$STATE/python" 2>/dev/null || echo "$REPO/backend/.venv/bin/python")}

# --- process helpers ---------------------------------------------------------

port_open() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# launch NAME DIR CMD... — background CMD in its own process group, log to
# DIR/NAME.log, record its pid and start time (the start time guards `down`
# against a recycled pid).
launch() {
  local name=$1 dir=$2 pid
  shift 2
  set -m
  nohup "$@" >"$dir/$name.log" 2>&1 </dev/null &
  pid=$!
  disown "$pid" 2>/dev/null || true
  set +m
  echo "$pid" >"$dir/$name.pid"
  ps -p "$pid" -o lstart= >"$dir/$name.start" 2>/dev/null || true
}

alive() { # NAME [DIR]
  local f="${2:-$STATE}/$1.pid"
  [ -f "$f" ] && kill -0 "$(cat "$f")" 2>/dev/null
}

pid_of() { cat "${2:-$STATE}/$1.pid" 2>/dev/null || echo null; }

stop() { # NAME [DIR]
  local name=$1 dir=${2:-$STATE} pid started
  [ -f "$dir/$name.pid" ] || return 0
  pid=$(cat "$dir/$name.pid")
  if kill -0 "$pid" 2>/dev/null; then
    started=$(ps -p "$pid" -o lstart= 2>/dev/null || true)
    if [ -f "$dir/$name.start" ] && [ "$started" != "$(cat "$dir/$name.start")" ]; then
      log "$name: pid $pid now belongs to another process, leaving it alone"
    else
      kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
      for _ in $(seq 1 20); do
        kill -0 -- "-$pid" 2>/dev/null || kill -0 "$pid" 2>/dev/null || break
        sleep 0.5
      done
      kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
    fi
  fi
  rm -f "$dir/$name.pid" "$dir/$name.start"
}

stop_processes() {
  local f svc
  for f in "$STATE"/extra/*.pid; do
    [ -e "$f" ] && stop "$(basename "$f" .pid)" "$STATE/extra"
  done
  rm -f "$DESKTOP_DAEMON"
  for svc in web backend server proxy tunnel; do stop "$svc"; done
}

# The watcher goes first, so it never sees the database stop and races this.
stop_all() {
  stop watch
  stop_processes
  if command -v docker >/dev/null 2>&1 && docker container inspect "$PG_CONTAINER" >/dev/null 2>&1; then
    docker stop "$PG_CONTAINER" >/dev/null 2>&1 || true
  fi
}

# A local preview (`--provider local`) runs no tunnel.
expected_services() {
  if [ "${TUNNEL_PROVIDER:-}" = local ]; then echo "proxy server backend web"; else echo "$SERVICES"; fi
}

# Cookies are kept per host whatever the port, so previews sharing 127.0.0.1 sign
# each other out; *.localhost is always this machine. A DNS label holds 63 characters.
local_host() {
  local label
  label=$(printf '%s' "$SLUG" | cut -c1-63 | sed 's/^-*//; s/-*$//')
  echo "${label:-preview}.localhost"
}

# The realtime URL that goes with PUBLIC_URL: wss behind a tunnel, ws locally.
ws_url() {
  case $PUBLIC_URL in
    https://*) echo "wss://${PUBLIC_URL#https://}/ws" ;;
    *) echo "ws://${PUBLIC_URL#http://}/ws" ;;
  esac
}

any_alive() {
  local svc
  for svc in $SERVICES; do alive "$svc" && return 0; done
  return 1
}

# wait_http NAME URL SECONDS — until URL answers below 500 (or NAME dies).
wait_http() {
  local name=$1 url=$2 timeout=$3 code
  for _ in $(seq 1 "$timeout"); do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$url" 2>/dev/null || true)
    if [ -n "$code" ] && [ "$code" != 000 ] && [ "$code" -lt 500 ]; then return 0; fi
    if ! alive "$name"; then
      tail -n 25 "$STATE/$name.log" >&2 || true
      die "$name exited during startup (log: $STATE/$name.log)"
    fi
    sleep 1
  done
  tail -n 25 "$STATE/$name.log" >&2 || true
  die "$name did not answer at $url within ${timeout}s (log: $STATE/$name.log)"
}

load_state() {
  [ -f "$STATE/ports" ] || die "no preview state for $REPO (run: stack-preview.sh up)"
  # shellcheck disable=SC1091
  . "$STATE/ports"
  # shellcheck disable=SC1091
  [ -f "$STATE/public" ] && . "$STATE/public"
  # shellcheck disable=SC1091
  [ -f "$STATE/accounts" ] && . "$STATE/accounts"
  # shellcheck disable=SC1091
  [ -f "$STATE/auth" ] && . "$STATE/auth"
  AUTH=${AUTH:-builtin}
  WEB_MODE=$(cat "$STATE/web_mode" 2>/dev/null || echo web)
  DATABASE_URL="postgresql://vicoa:vicoa@127.0.0.1:$PG_PORT/vicoa"
  PUBLIC_URL=${PUBLIC_URL:-}
}

json_field() { # FIELD — read JSON on stdin, print one top-level field
  "$PY" -c 'import json, sys; print(json.load(sys.stdin).get(sys.argv[1], ""))' "$1"
}

backend_auth() { # sign-in|sign-up EMAIL PASSWORD [DISPLAY_NAME] -> prints "<code> <body>"
  local body
  body=$("$PY" -c 'import json, sys; d = {"email": sys.argv[1], "password": sys.argv[2]}
if len(sys.argv) > 3: d["display_name"] = sys.argv[3]
print(json.dumps(d))' "${@:2}")
  curl -s -w '\n%{http_code}' -X POST "http://127.0.0.1:$BACKEND_PORT/api/v1/auth/builtin/$1" \
    -H 'content-type: application/json' -d "$body"
}

# Bea exists in this preview's database only when an `up --viewer` seeded her.
has_viewer() { [ -f "$STATE/viewer" ]; }

token_for() { # owner|viewer
  local email password out
  case $1 in
    owner) email=$OWNER_EMAIL password=${OWNER_PASSWORD:-} ;;
    viewer)
      has_viewer || die "this preview has no second account; run \`down --keep-db\`, then \`up --viewer\`"
      email=$VIEWER_EMAIL password=${VIEWER_PASSWORD:-}
      ;;
    *) die "token: expected owner or viewer" ;;
  esac
  [ -n "$password" ] || die "no seeded accounts recorded in $STATE/accounts"
  out=$(backend_auth sign-in "$email" "$password")
  [ "${out##*$'\n'}" = 200 ] || die "sign-in as $email failed (HTTP ${out##*$'\n'})"
  printf '%s' "${out%$'\n'*}" | json_field access_token
}

# No key with hosted sign-in, which has no seeded accounts, or in desktop mode,
# which only `check` can sign in to.
sign_in_link() { # owner|viewer
  local key=${OWNER_LINK_KEY:-}
  [ "$1" = viewer ] && key=${VIEWER_LINK_KEY:-}
  [ "${AUTH:-builtin}" = builtin ] && [ "${WEB_MODE:-web}" = web ] || key=""
  echo "$PUBLIC_URL/sign-in${key:+?key=$key}"
}

# VAR=value pairs describing the running preview, for seeds and side processes.
preview_vars() {
  printf '%s\n' \
    "PREVIEW_REPO=$REPO" \
    "PREVIEW_STATE=$STATE" \
    "PREVIEW_URL=$PUBLIC_URL" \
    "PREVIEW_LOOPBACK_URL=http://127.0.0.1:$PROXY_PORT" \
    "PREVIEW_BACKEND=http://127.0.0.1:$BACKEND_PORT" \
    "PREVIEW_SERVER=http://127.0.0.1:$SERVER_PORT" \
    "PREVIEW_BACKEND_PORT=$BACKEND_PORT" \
    "PREVIEW_SERVER_PORT=$SERVER_PORT" \
    "PREVIEW_WEB_PORT=$WEB_PORT" \
    "PREVIEW_PYTHON=$PY" \
    "PREVIEW_DESKTOP_DAEMON=$DESKTOP_DAEMON" \
    "PYTHONPATH=$REPO/backend/src" \
    "DATABASE_URL=$DATABASE_URL" \
    "OWNER_EMAIL=$OWNER_EMAIL" \
    "OWNER_PASSWORD=${OWNER_PASSWORD:-}"
  if has_viewer; then
    printf '%s\n' "VIEWER_EMAIL=$VIEWER_EMAIL" "VIEWER_PASSWORD=${VIEWER_PASSWORD:-}"
  fi
}

# --- up ----------------------------------------------------------------------

alloc_ports() {
  local hash base p busy
  hash=$(printf '%s' "$REPO" | cksum | cut -d' ' -f1)
  base=$((20000 + (hash % 900) * 10))
  for _ in $(seq 1 30); do
    busy=0
    for p in $((base + 1)) $((base + 2)) $((base + 3)) $((base + 4)); do
      if port_open "$p"; then busy=1; fi
    done
    # The Postgres port only has to be free when the container is created.
    if [ "$busy" = 0 ] && { [ "$PG_EXISTS" = 1 ] || ! port_open "$base"; }; then
      PG_PORT=$base BACKEND_PORT=$((base + 1)) SERVER_PORT=$((base + 2))
      WEB_PORT=$((base + 3)) PROXY_PORT=$((base + 4))
      return 0
    fi
    base=$((base + 10))
    [ "$base" -gt 29990 ] && base=20000
  done
  die "could not find five free ports in 20000-29999"
}

preflight() {
  local cmd
  for cmd in docker node curl openssl git; do
    command -v "$cmd" >/dev/null 2>&1 || die "$cmd is required"
  done
  docker info >/dev/null 2>&1 || die "Docker is not running"
  [ -x "$PY" ] || die "no backend venv at $PY (run backend/scripts/dev-setup.sh, or set VICOA_PREVIEW_PYTHON)"
  "$PY" -c 'import alembic, fastapi, psycopg2, sqlalchemy, uvicorn' 2>/dev/null ||
    die "$PY is missing backend dependencies (run backend/scripts/dev-setup.sh)"
  # Settings reads `.env` from the working directory, and alembic has to run
  # from backend/src/shared.
  [ ! -e "$REPO/backend/src/shared/.env" ] ||
    die "$REPO/backend/src/shared/.env exists; alembic would load it. Move it aside first."
  if [ "$AUTH" = supabase ]; then
    [ -n "${SUPABASE_URL:-}" ] && [ -n "${SUPABASE_ANON_KEY:-}" ] ||
      die "--auth supabase needs SUPABASE_URL and SUPABASE_ANON_KEY in the environment"
  fi
  if [ -n "$ENV_FILE" ]; then
    [ -f "$ENV_FILE" ] || die "--env-file $ENV_FILE does not exist"
    ENV_FILE=$(cd "$(dirname "$ENV_FILE")" && pwd -P)/$(basename "$ENV_FILE")
  fi
}

other_next_dev() { # pids of next dev servers already serving this checkout's apps/web
  local pid cwd
  for pid in $(pgrep -f 'next dev|next-server|next/dist/bin/next' 2>/dev/null || true); do
    if [ -e "/proc/$pid/cwd" ]; then
      cwd=$(readlink "/proc/$pid/cwd" 2>/dev/null || true)
    else
      cwd=$(lsof -a -d cwd -p "$pid" -Fn 2>/dev/null | sed -n 's/^n//p' | head -n1)
    fi
    [ "$cwd" = "$REPO/apps/web" ] && echo "$pid"
  done
  return 0
}

start_postgres() {
  if [ "$PG_EXISTS" = 1 ]; then
    docker start "$PG_CONTAINER" >/dev/null
    PG_PORT=$(docker port "$PG_CONTAINER" 5432/tcp | head -n1 | awk -F: '{print $NF}')
    log "postgres: reusing container $PG_CONTAINER on 127.0.0.1:$PG_PORT"
  else
    # `down` deletes the image when nothing else uses it, so pull it visibly
    # rather than let `docker run` stall silently on a 400 MB download.
    if ! docker image inspect "$PG_IMAGE" >/dev/null 2>&1; then
      log "pulling $PG_IMAGE"
      docker pull -q "$PG_IMAGE" >/dev/null
    fi
    docker run -d --name "$PG_CONTAINER" --label "vicoa-stack-preview=$REPO" \
      -p "127.0.0.1:$PG_PORT:5432" \
      -e POSTGRES_USER=vicoa -e POSTGRES_PASSWORD=vicoa -e POSTGRES_DB=vicoa \
      "$PG_IMAGE" >/dev/null
    rm -f "$STATE/seeded" "$STATE/viewer"
    log "postgres: created container $PG_CONTAINER on 127.0.0.1:$PG_PORT"
  fi
  for _ in $(seq 1 60); do
    # TCP, not the socket: the image's init server is socket-only, so this
    # only succeeds once the real server is up.
    docker exec "$PG_CONTAINER" pg_isready -h 127.0.0.1 -U vicoa -d vicoa >/dev/null 2>&1 && return 0
    sleep 1
  done
  die "postgres did not become ready (docker logs $PG_CONTAINER)"
}

start_db_watch() {
  stop watch
  launch watch "$STATE" "$BASH" "$SCRIPT_DIR/$(basename "${BASH_SOURCE[0]}")" _watch --repo "$REPO"
}

migrate() {
  log "migrating the database (alembic upgrade head)"
  (cd "$REPO/backend/src/shared" &&
    env -i "HOME=$HOME" "PATH=$BASE_PATH" "LANG=${LANG:-en_US.UTF-8}" \
      "PYTHONPATH=$REPO/backend/src" "DATABASE_URL=$DATABASE_URL" \
      "$PY" -m alembic upgrade head >"$STATE/migrate.log" 2>&1) ||
    { tail -n 25 "$STATE/migrate.log" >&2; die "migration failed (log: $STATE/migrate.log)"; }
}

start_tunnel() {
  local provider url
  if [ "$PROVIDER" = local ]; then
    PUBLIC_URL="http://$(local_host):$PROXY_PORT" TUNNEL_PROVIDER=local CLIENT_IP_HEADER=""
    return 0
  fi
  for provider in ${PROVIDER:-cloudflare ngrok}; do
    url=""
    case $provider in
      cloudflare)
        command -v cloudflared >/dev/null 2>&1 || { log "cloudflared is not installed"; continue; }
        launch tunnel "$STATE" cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$PROXY_PORT"
        for _ in $(seq 1 60); do
          url=$(grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' "$STATE/tunnel.log" 2>/dev/null |
            grep -v '^https://api\.' | head -n1 || true)
          [ -n "$url" ] && break
          alive tunnel || break
          sleep 1
        done
        CLIENT_IP_HEADER=Cf-Connecting-Ip
        ;;
      ngrok)
        command -v ngrok >/dev/null 2>&1 || { log "ngrok is not installed"; continue; }
        # Read the URL from our own log, not :4040 — another ngrok may own that port.
        launch tunnel "$STATE" ngrok http "127.0.0.1:$PROXY_PORT" --log stdout --log-format logfmt
        for _ in $(seq 1 60); do
          url=$(grep -Eo 'url=https://[^ ]+' "$STATE/tunnel.log" 2>/dev/null | head -n1 | sed 's/^url=//' || true)
          [ -n "$url" ] && break
          alive tunnel || break
          sleep 1
        done
        CLIENT_IP_HEADER=X-Forwarded-For
        ;;
      *) die "unknown --provider $provider (cloudflare or ngrok)" ;;
    esac
    if [ -n "$url" ]; then
      PUBLIC_URL=$url TUNNEL_PROVIDER=$provider
      return 0
    fi
    tail -n 15 "$STATE/tunnel.log" >&2 || true
    log "$provider tunnel did not come up"
    stop tunnel
  done
  die "no tunnel could be started (install cloudflared, e.g. brew install cloudflared; or authenticate ngrok: ngrok config add-authtoken <token>)"
}

write_backend_env() { # true|false — BUILTIN_ALLOW_SIGNUP
  (
    umask 077
    cat >"$STATE/backend.env" <<EOF
ENVIRONMENT='preview'
AUTH_PROVIDER='$AUTH'
BUILTIN_ALLOW_SIGNUP='$1'
DATABASE_URL='$DATABASE_URL'
JWT_PRIVATE_KEY_FILE='$STATE/keys/jwt_private.pem'
JWT_PUBLIC_KEY_FILE='$STATE/keys/jwt_public.pem'
FRONTEND_URLS='["$PUBLIC_URL"]'
WEB_APP_URL='$PUBLIC_URL'
VICOA_WS_URL='$WS_URL'
INTERNAL_BROADCAST_URL='http://127.0.0.1:$SERVER_PORT/_internal/broadcast'
INTERNAL_BROADCAST_TOKEN='$BROADCAST_TOKEN'
CLIENT_IP_HEADER='$CLIENT_IP_HEADER'
PYTHONPATH="$REPO/backend/src\${PYTHONPATH:+:\$PYTHONPATH}"
EOF
    if [ "$AUTH" = supabase ]; then
      printf "SUPABASE_URL='%s'\nSUPABASE_ANON_KEY='%s'\n" "$SUPABASE_URL" "$SUPABASE_ANON_KEY" >>"$STATE/backend.env"
    fi
  )
}

# start_py NAME PORT APP [VAR=value...] — uvicorn with an empty environment,
# from an empty directory. --env-file is sourced first so the preview's own
# values always win.
start_py() {
  local name=$1 port=$2 app=$3
  shift 3
  # shellcheck disable=SC2016  # the single-quoted script is expanded by the inner shell
  launch "$name" "$STATE" env -i "HOME=$HOME" "PATH=$BASE_PATH" "LANG=${LANG:-en_US.UTF-8}" \
    /bin/bash -c 'cd "$1" || exit 1
set -a
if [ -n "$2" ]; then . "$2"; fi
. "$3"
set +a
shift 3
exec "$@"' stack-preview "$STATE/run" "$ENV_FILE" "$STATE/backend.env" \
    env "$@" "$PY" -m uvicorn "$app" --host 127.0.0.1 --port "$port"
}

start_backend() { start_py backend "$BACKEND_PORT" backend.main:app; }

start_server() {
  start_py server "$SERVER_PORT" servers.app:app ENABLE_WEBSOCKET=true "MCP_SERVER_PORT=$SERVER_PORT"
}

start_web() {
  local node next f key
  node=$(command -v node)
  next="$REPO/apps/web/node_modules/next/dist/bin/next"
  if [ ! -f "$next" ]; then
    command -v pnpm >/dev/null 2>&1 || die "apps/web has no node_modules and pnpm is not on PATH"
    log "installing web dependencies (pnpm install --frozen-lockfile)"
    (cd "$REPO/apps/web" && pnpm install --frozen-lockfile) >&2 || die "pnpm install failed"
  fi
  # Next loads apps/web/.env* itself, but never over a variable that is already
  # set — so blank every key those files define (hosted Supabase, PostHog,
  # Stripe, ...) and set only what the preview needs.
  local web_env=()
  for f in .env .env.local .env.development .env.development.local; do
    [ -f "$REPO/apps/web/$f" ] || continue
    while IFS= read -r key; do
      web_env+=("$key=")
    done < <(sed -n -E 's/^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)=.*/\2/p' "$REPO/apps/web/$f")
  done
  web_env+=(
    "NEXT_TELEMETRY_DISABLED=1"
    "NEXT_PUBLIC_AUTH_PROVIDER=$AUTH"
    "NEXT_PUBLIC_BACKEND_API_URL=$PUBLIC_URL"
    "NEXT_PUBLIC_VICOA_WS_URL=$WS_URL"
    "BACKEND_INTERNAL_URL=http://127.0.0.1:$BACKEND_PORT"
    "BASE_URL=$PUBLIC_URL"
  )
  if [ "$WEB_MODE" = desktop ]; then
    web_env+=(
      "NEXT_PUBLIC_VICOA_DESKTOP=1"
      "NEXT_PUBLIC_SUPABASE_URL=$DESKTOP_SUPABASE_URL"
      "NEXT_PUBLIC_SUPABASE_ANON_KEY=preview-desktop"
    )
  fi
  if [ "$AUTH" = supabase ]; then
    web_env+=(
      "NEXT_PUBLIC_SUPABASE_URL=$SUPABASE_URL"
      "NEXT_PUBLIC_SUPABASE_ANON_KEY=$SUPABASE_ANON_KEY"
      "SUPABASE_URL=$SUPABASE_URL"
      "SUPABASE_ANON_KEY=$SUPABASE_ANON_KEY"
    )
  fi
  (cd "$REPO/apps/web" &&
    launch web "$STATE" env -i "HOME=$HOME" "PATH=$(dirname "$node"):$BASE_PATH" \
      "LANG=${LANG:-en_US.UTF-8}" "TMPDIR=${TMPDIR:-/tmp}" "${web_env[@]}" \
      "$node" "$next" dev --turbopack -H 127.0.0.1 -p "$WEB_PORT")
}

# Existing lines are never replaced: a database that `down` kept has accounts
# with these passwords.
load_accounts() {
  local var
  for var in OWNER_PASSWORD VIEWER_PASSWORD OWNER_LINK_KEY VIEWER_LINK_KEY; do
    grep -qs "^$var=" "$STATE/accounts" ||
      (umask 077 && printf "%s='%s'\n" "$var" "$(openssl rand -hex 8)" >>"$STATE/accounts")
  done
  # shellcheck disable=SC1091
  . "$STATE/accounts"
}

seed_accounts() {
  local pairs=("owner:$OWNER_EMAIL:$OWNER_PASSWORD:Ada") pair email password name out code
  [ "$VIEWER" = 1 ] && pairs+=("viewer:$VIEWER_EMAIL:$VIEWER_PASSWORD:Bea")
  for pair in "${pairs[@]}"; do
    IFS=: read -r _ email password name <<<"$pair"
    out=$(backend_auth sign-up "$email" "$password" "$name")
    code=${out##*$'\n'}
    if [ "$code" != 200 ]; then
      out=$(backend_auth sign-in "$email" "$password")
      code=${out##*$'\n'}
      [ "$code" = 200 ] || die "could not create or sign in $email (HTTP $code). Reset with: stack-preview.sh down --purge"
    fi
  done
  touch "$STATE/seeded"
  [ "$VIEWER" = 1 ] && touch "$STATE/viewer"
  return 0
}

# public_probe PATH — status code through the tunnel; tolerates the few seconds
# before a fresh quick-tunnel hostname resolves.
public_probe() {
  local code
  for _ in $(seq 1 45); do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 120 "$PUBLIC_URL$1" 2>/dev/null || true)
    if [ -n "$code" ] && [ "$code" != 000 ] && [ "$code" != 530 ] && [ "$code" != 502 ]; then
      echo "$code"
      return 0
    fi
    sleep 2
  done
  echo "${code:-000}"
}

ws_probe() { # TOKEN — handshake through the tunnel exactly as the browser does
  curl -s --http1.1 -o /dev/null -w '%{http_code}' --max-time 8 \
    -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
    -H "Sec-WebSocket-Key: $(openssl rand -base64 16)" \
    -H "Sec-WebSocket-Protocol: vicoa-ws, vicoa-supabase.$1" \
    -H "Origin: $PUBLIC_URL" "$PUBLIC_URL/ws" 2>/dev/null || true
}

cmd_up() {
  if [ -f "$STATE/ports" ] && any_alive; then
    log "a preview of $REPO is already running; showing its status (\`down\` first to restart it)"
    if [ "$VIEWER" = 1 ] && ! has_viewer; then
      log "it has no second account; to add Bea and keep the data: \`down --keep-db\`, then \`up --viewer\` (new URL)"
    fi
    cmd_status
    return 0
  fi
  # Builtin unless asked for: a mobile review must not leave the next `up` on
  # hosted sign-in. `restart` keeps the running preview's mode (load_state).
  AUTH=${AUTH:-builtin}
  WEB_MODE=${MODE:-web}
  [ "$VIEWER" = 1 ] && [ "$AUTH" = supabase ] &&
    die "--viewer seeds a builtin account; with --auth supabase people sign in with their own"
  [ "$WEB_MODE" = desktop ] && [ "$AUTH" = supabase ] &&
    die "--mode desktop signs in with the seeded builtin accounts; drop --auth supabase"
  if [ "$AUTH" = supabase ] && { [ -z "${SUPABASE_URL:-}" ] || [ -z "${SUPABASE_ANON_KEY:-}" ]; }; then
    # shellcheck disable=SC1091
    [ -f "$STATE/supabase.env" ] && . "$STATE/supabase.env"
  fi
  preflight
  local others
  others=$(other_next_dev)
  [ -z "$others" ] || die "a next dev server (pid $(echo "$others" | tr '\n' ' ')) already serves $REPO/apps/web, and two dev servers would fight over apps/web/.next. Stop it if it is yours, or preview from another worktree."

  mkdir -p "$STATE/run" "$STATE/extra"
  chmod 700 "$STATE"
  printf '%s\n' "$PY" >"$STATE/python"
  UP_IN_PROGRESS=1

  PG_EXISTS=0
  docker container inspect "$PG_CONTAINER" >/dev/null 2>&1 && PG_EXISTS=1
  alloc_ports
  start_postgres
  start_db_watch
  DATABASE_URL="postgresql://vicoa:vicoa@127.0.0.1:$PG_PORT/vicoa"
  printf 'PG_PORT=%s\nBACKEND_PORT=%s\nSERVER_PORT=%s\nWEB_PORT=%s\nPROXY_PORT=%s\n' \
    "$PG_PORT" "$BACKEND_PORT" "$SERVER_PORT" "$WEB_PORT" "$PROXY_PORT" >"$STATE/ports"
  migrate

  [ -f "$STATE/keys/jwt_private.pem" ] ||
    bash "$REPO/backend/scripts/generate-jwt-keys.sh" "$STATE/keys" >/dev/null
  BROADCAST_TOKEN=$(openssl rand -hex 32)

  local sign_ins=""
  if [ "$AUTH" = builtin ]; then
    load_accounts
    sign_ins="$OWNER_LINK_KEY $OWNER_EMAIL $OWNER_PASSWORD"$'\n'"$VIEWER_LINK_KEY $VIEWER_EMAIL $VIEWER_PASSWORD"
  fi

  # The proxy first, so the tunnel has something to point at; the tunnel next,
  # because the backend allowlist and the web bundle both need its URL.
  PREVIEW_SIGN_INS=$sign_ins launch proxy "$STATE" "$(command -v node)" "$SCRIPT_DIR/proxy.mjs" \
    "$PROXY_PORT" "$WEB_PORT" "$BACKEND_PORT" "$SERVER_PORT"
  for _ in $(seq 1 20); do port_open "$PROXY_PORT" && break; sleep 0.5; done
  port_open "$PROXY_PORT" || die "proxy did not start (log: $STATE/proxy.log)"
  start_tunnel
  WS_URL=$(ws_url)
  printf "PUBLIC_URL='%s'\nTUNNEL_PROVIDER='%s'\n" "$PUBLIC_URL" "$TUNNEL_PROVIDER" >"$STATE/public"
  printf '%s' "$ENV_FILE" >"$STATE/env_file"
  printf "AUTH='%s'\n" "$AUTH" >"$STATE/auth"
  echo "$WEB_MODE" >"$STATE/web_mode"
  if [ "$AUTH" = supabase ]; then
    (
      umask 077
      printf "SUPABASE_URL='%s'\nSUPABASE_ANON_KEY='%s'\n" "$SUPABASE_URL" "$SUPABASE_ANON_KEY" >"$STATE/supabase.env"
    )
  fi
  log "url: $PUBLIC_URL ($TUNNEL_PROVIDER)"

  # Sign-up opens only while an account still has to be created: the first
  # `up` on a database, or an `up --viewer` on one that has no Bea yet.
  local needs_signup=0 signup=true
  [ -f "$STATE/seeded" ] || needs_signup=1
  [ "$VIEWER" = 1 ] && ! has_viewer && needs_signup=1
  [ "$ALLOW_SIGNUP" = 1 ] || [ "$needs_signup" = 1 ] || signup=false
  write_backend_env "$signup"

  log "starting server, backend and web"
  start_server
  start_backend
  start_web
  wait_http server "http://127.0.0.1:$SERVER_PORT/health" 90
  wait_http backend "http://127.0.0.1:$BACKEND_PORT/health" 90
  # Hosted sign-in has no accounts to seed: people sign in with their own.
  [ "$AUTH" = builtin ] && seed_accounts
  if [ "$AUTH" = builtin ] && [ "$signup" = true ] && [ "$ALLOW_SIGNUP" = 0 ]; then
    # Accounts exist now; close sign-up so the public URL can't mint more.
    write_backend_env false
    stop backend
    start_backend
    wait_http backend "http://127.0.0.1:$BACKEND_PORT/health" 90
  fi
  log "waiting for the web dev server (first compile can take a minute)"
  wait_http web "http://127.0.0.1:$WEB_PORT/sign-in" 240

  log "checking the stack through the public URL"
  local page_code api_out api_code token ws_code link link_out
  page_code=$(public_probe /sign-in)
  if [ "$AUTH" = supabase ]; then
    # No password to sign in with here: a 401 from an authenticated route
    # proves the API answers through the tunnel and enforces auth; the
    # websocket waits for a real session.
    api_code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 30 "$PUBLIC_URL/api/v1/auth/me" 2>/dev/null || true)
    curl -s -o /dev/null --max-time 180 "$PUBLIC_URL/dashboard" 2>/dev/null || true
    UP_IN_PROGRESS=0
    local status=ok message="Full stack up on one URL, signing in with hosted Supabase. The websocket is checked once someone signs in."
    if [ "$page_code" != 200 ] || [ "$api_code" != 401 ]; then
      status=error
      message="Started, but the public check failed: page $page_code, api $api_code (401 expected). Logs: $STATE"
    fi
    print_result "$status" "$message"
    [ "$status" = ok ]
    return
  fi
  api_out=$(curl -s -w '\n%{http_code}' --max-time 30 -X POST "$PUBLIC_URL/api/v1/auth/builtin/sign-in" \
    -H 'content-type: application/json' \
    -d "{\"email\":\"$OWNER_EMAIL\",\"password\":\"$OWNER_PASSWORD\"}" 2>/dev/null || true)
  api_code=${api_out##*$'\n'}
  token=""
  [ "$api_code" = 200 ] && token=$(printf '%s' "${api_out%$'\n'*}" | json_field access_token)
  ws_code=000
  [ -n "$token" ] && ws_code=$(ws_probe "$token")
  # `-b ''` makes curl keep the session cookie across the redirects. This also
  # compiles the dashboard, so the reviewer's first click doesn't wait for it.
  link=$(sign_in_link owner)
  [ "$WEB_MODE" = web ] || link=$PUBLIC_URL/dashboard
  link_out=$(curl -s -L -b '' -o /dev/null -w '%{http_code} %{url_effective}' --max-time 180 "$link" 2>/dev/null || true)

  UP_IN_PROGRESS=0
  local status=ok message
  message="Full stack up: web, REST and realtime all on one URL."
  [ "$WEB_MODE" = web ] && message="$message The sign_in link opens it signed in as the owner."
  if [ "$page_code" != 200 ] || [ "$api_code" != 200 ] || [ "$ws_code" != 101 ]; then
    status=error
    message="Started, but the public check failed: page $page_code, api $api_code, websocket $ws_code (101 expected). Logs: $STATE"
  elif [[ $link_out != "200 $PUBLIC_URL/dashboard"* ]]; then
    status=error
    message="Started, but opening the sign_in link did not reach the dashboard (it ended at: $link_out). Logs: $STATE"
  fi
  print_result "$status" "$message"
  [ "$status" = ok ]
}

print_result() { # STATUS MESSAGE
  local signup=closed
  grep -q "BUILTIN_ALLOW_SIGNUP='true'" "$STATE/backend.env" 2>/dev/null && signup=open
  printf '%s\n' \
    "* status: $1" \
    "* provider: ${TUNNEL_PROVIDER:-none}" \
    "* local_url: $([ "${TUNNEL_PROVIDER:-}" = local ] && echo "$PUBLIC_URL" || echo "http://127.0.0.1:$PROXY_PORT")" \
    "* port: $PROXY_PORT" \
    "* pid: $(pid_of proxy)" \
    "* message: $2" \
    "* public_url: ${PUBLIC_URL:-null}" \
    "* sign_in: $([ -n "${PUBLIC_URL:-}" ] && sign_in_link owner || echo null)" \
    "* auth: ${AUTH:-builtin}" \
    "* web: ${WEB_MODE:-web}" \
    "* owner: $([ "${AUTH:-builtin}" = builtin ] && echo "$OWNER_EMAIL / ${OWNER_PASSWORD:-?}" || echo "none (sign in with a hosted Supabase account)")"
  if [ "${AUTH:-builtin}" = builtin ] && has_viewer; then
    echo "* viewer: $VIEWER_EMAIL / ${VIEWER_PASSWORD:-?}"
    [ -z "${PUBLIC_URL:-}" ] || echo "* viewer_sign_in: $(sign_in_link viewer)"
  fi
  printf '%s\n' \
    "* signup: $signup" \
    "* state: $STATE" \
    "* stop: $SCRIPT_DIR/stack-preview.sh down --repo $REPO"
}

# --- other commands ----------------------------------------------------------

cmd_status() {
  load_state
  local svc line="" code status=ok
  for svc in $(expected_services); do
    if alive "$svc"; then line="$line $svc=up"; else line="$line $svc=down"; status=error; fi
  done
  if docker container inspect -f '{{.State.Running}}' "$PG_CONTAINER" 2>/dev/null | grep -q true; then
    line="$line postgres=up"
  else
    line="$line postgres=down"
    status=error
  fi
  code=000
  [ -n "$PUBLIC_URL" ] && code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 30 "$PUBLIC_URL/sign-in" 2>/dev/null || true)
  [ "$code" = 200 ] || status=error
  print_result "$status" "${line# } public=$code"
}

cmd_env() {
  load_state
  local pair
  while IFS= read -r pair; do
    printf 'export %s=%q\n' "${pair%%=*}" "${pair#*=}"
  done < <(preview_vars)
}

cmd_token() {
  load_state
  [ ${#ARGS[@]} = 1 ] || die "usage: stack-preview.sh token owner|viewer"
  token_for "${ARGS[0]}"
  echo
}

cmd_seed() {
  load_state
  [ ${#ARGS[@]} = 1 ] || die "usage: stack-preview.sh seed FILE"
  local file vars=() pair
  file=$(cd "$(dirname "${ARGS[0]}")" && pwd -P)/$(basename "${ARGS[0]}")
  [ -f "$file" ] || die "$file does not exist"
  alive backend || die "the preview backend is not running"
  while IFS= read -r pair; do vars+=("$pair"); done < <(preview_vars)
  # Hosted sign-in has no seeded passwords: seeds write rows directly.
  if [ "$AUTH" = builtin ]; then
    vars+=("OWNER_TOKEN=$(token_for owner)")
    has_viewer && vars+=("VIEWER_TOKEN=$(token_for viewer)")
  fi
  # Same clean environment as the services: from the empty run dir, so
  # importing the backend's settings loads no checkout .env.
  case $file in
    *.py)
      (cd "$STATE/run" && env -i "HOME=$HOME" "PATH=$BASE_PATH" "LANG=${LANG:-en_US.UTF-8}" \
        "${vars[@]}" "$PY" "$file")
      ;;
    *)
      (cd "$STATE/run" && env -i "HOME=$HOME" "PATH=$PATH" "LANG=${LANG:-en_US.UTF-8}" \
        "${vars[@]}" /bin/bash "$file")
      ;;
  esac
}

# Headless-browser check at the public URL, the way the reviewer will see it.
# Screenshots stay off unless asked for: reading an image costs an agent far
# more than the line of text saying whether the page is right.
cmd_check() {
  load_state
  [ "$AUTH" = builtin ] || die "check signs in with the seeded accounts; with --auth supabase, sign in by hand"
  alive proxy || die "the preview is not running (run: stack-preview.sh up)"
  alive web || die "the preview's web server is not running (run: stack-preview.sh restart web)"
  [ -n "$PUBLIC_URL" ] || die "no public URL recorded in $STATE"
  command -v node >/dev/null 2>&1 || die "node not found"
  local email password script="" shots=""
  case ${AS:-owner} in
    owner) email=$OWNER_EMAIL password=${OWNER_PASSWORD:-} ;;
    viewer)
      has_viewer || die "this preview has no second account; run \`down --keep-db\`, then \`up --viewer\`"
      email=$VIEWER_EMAIL password=${VIEWER_PASSWORD:-}
      ;;
    *) die "--as expects owner or viewer" ;;
  esac
  [ -n "$password" ] || die "no seeded accounts recorded in $STATE/accounts"
  [ ${#ARGS[@]} -gt 0 ] || [ -n "$CHECK_SCRIPT" ] ||
    die "usage: stack-preview.sh check [--as owner|viewer] [--shot] [--viewport WxH] [--script FILE] [PATH...]"
  if [ -n "$CHECK_SCRIPT" ]; then
    [ -f "$CHECK_SCRIPT" ] || die "$CHECK_SCRIPT does not exist"
    script=$(cd "$(dirname "$CHECK_SCRIPT")" && pwd -P)/$(basename "$CHECK_SCRIPT")
  fi
  if [ "$SHOT" = 1 ]; then
    shots="$STATE/shots"
    mkdir -p "$shots"
  fi
  [ "$WEB_MODE" = desktop ] || [ -z "$PLATFORM" ] ||
    die "--platform is for a desktop preview (restart web --mode desktop)"
  local daemon_port="" daemon_nonce=""
  if [ "$WEB_MODE" = desktop ]; then
    [ -f "$DESKTOP_DAEMON" ] ||
      die "a desktop preview needs the desktop's own daemon: .agents/skills/verify-vicoa/scripts/fake-machine.sh up NAME --local"
    daemon_port=$(sed -n 's/^PORT=//p' "$DESKTOP_DAEMON")
    daemon_nonce=$(sed -n 's/^NONCE=//p' "$DESKTOP_DAEMON")
  fi
  PREVIEW_URL="$PUBLIC_URL" PREVIEW_REPO="$REPO" \
    PREVIEW_CHECK_EMAIL="$email" PREVIEW_CHECK_PASSWORD="$password" \
    PREVIEW_CHECK_SHOTS="$shots" PREVIEW_CHECK_VIEWPORT="$VIEWPORT" PREVIEW_CHECK_SCRIPT="$script" \
    PREVIEW_WEB_MODE="$WEB_MODE" PREVIEW_CHECK_PLATFORM="${PLATFORM:-darwin}" PREVIEW_CHECK_THEME="$THEME" \
    PREVIEW_DESKTOP_SUPABASE_URL="$DESKTOP_SUPABASE_URL" \
    PREVIEW_DESKTOP_DAEMON_PORT="$daemon_port" PREVIEW_DESKTOP_DAEMON_NONCE="$daemon_nonce" \
    node "$SCRIPT_DIR/check.mjs" ${ARGS[@]+"${ARGS[@]}"}
}

cmd_run() {
  load_state
  [ ${#ARGS[@]} -ge 2 ] || die "usage: stack-preview.sh run NAME -- CMD..."
  local name=${ARGS[0]} vars=() pair
  case $name in *[!A-Za-z0-9_-]*) die "run: NAME may only use letters, digits, - and _" ;; esac
  alive "$name" "$STATE/extra" && die "$name is already running (pid $(pid_of "$name" "$STATE/extra"))"
  while IFS= read -r pair; do vars+=("$pair"); done < <(preview_vars)
  launch "$name" "$STATE/extra" env "${vars[@]}" "${ARGS[@]:1}"
  sleep 1
  alive "$name" "$STATE/extra" || { tail -n 20 "$STATE/extra/$name.log" >&2; die "$name exited immediately"; }
  log "$name: pid $(pid_of "$name" "$STATE/extra"), log $STATE/extra/$name.log"
}

# Restart services in place: same ports, same tunnel, so the reviewer's link
# keeps working. The web hot-reloads by itself; the Python processes don't.
cmd_restart() {
  load_state
  if [ ! -f "$STATE/public" ] || { [ "${TUNNEL_PROVIDER:-}" != local ] && ! alive tunnel; }; then
    die "no running preview to restart (run: stack-preview.sh up)"
  fi
  ENV_FILE=$(cat "$STATE/env_file" 2>/dev/null || true)
  WS_URL=$(ws_url)
  # shellcheck disable=SC1091
  [ "$AUTH" = supabase ] && [ -f "$STATE/supabase.env" ] && . "$STATE/supabase.env"
  local svc
  [ ${#ARGS[@]} -gt 0 ] || ARGS=(server backend)
  if [ -n "$MODE" ]; then
    case " ${ARGS[*]} " in *" web "*) ;; *) die "--mode applies to the web server: restart web --mode $MODE" ;; esac
    [ "$MODE" = desktop ] && [ "$AUTH" = supabase ] &&
      die "--mode desktop signs in with the seeded builtin accounts, and this preview uses --auth supabase"
    WEB_MODE=$MODE
    echo "$WEB_MODE" >"$STATE/web_mode"
  fi
  for svc in "${ARGS[@]}"; do
    case $svc in
      server) stop server; start_server; wait_http server "http://127.0.0.1:$SERVER_PORT/health" 90 ;;
      backend) stop backend; start_backend; wait_http backend "http://127.0.0.1:$BACKEND_PORT/health" 90 ;;
      web) stop web; start_web; wait_http web "http://127.0.0.1:$WEB_PORT/sign-in" 240 ;;
      *) die "restart: expected backend, server or web, got $svc" ;;
    esac
    log "$svc restarted (pid $(pid_of "$svc"))$([ "$svc" = web ] && echo ", $WEB_MODE mode")"
  done
}

# Delete the Postgres image once no container uses it, running or stopped, from
# any preview or project (the backend's compose file and integration tests use
# the same image). No -f, and the check comes first, so another preview's or
# project's container is never left without its image; whoever needs it next
# pulls it again.
remove_image_if_unused() {
  docker image inspect "$PG_IMAGE" >/dev/null 2>&1 || return 0
  if [ -n "$(docker ps -aq --filter "ancestor=$PG_IMAGE")" ]; then
    log "kept image $PG_IMAGE: other containers use it"
  elif docker image rm "$PG_IMAGE" >/dev/null 2>&1; then
    log "removed image $PG_IMAGE"
  fi
}

# A linked worktree (`git worktree add`) has its own git dir under the main
# checkout's common one; the main checkout's are the same.
is_worktree() {
  local dir common
  dir=$(git -C "$REPO" rev-parse --path-format=absolute --git-dir 2>/dev/null) || return 1
  common=$(git -C "$REPO" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || return 1
  [ "$dir" != "$common" ]
}

cmd_down() {
  local docker_up=0 has_db=0 keep=$KEEP_DB why=""
  # A worktree is short-lived, so its database goes with the preview; the main
  # checkout lives on, so it keeps one for the next `up`.
  if [ "$((KEEP_DB + DELETE_DB + PURGE))" = 0 ] && ! is_worktree; then
    keep=1
    why=" (main checkout; \`down --delete-db\` deletes it)"
  fi
  docker info >/dev/null 2>&1 && docker_up=1
  [ "$docker_up" = 1 ] && docker container inspect "$PG_CONTAINER" >/dev/null 2>&1 && has_db=1
  # The container is named after the checkout, so it can be found even when the
  # state dir is gone (a reboot empties /tmp). Bailing out on a missing state dir
  # is what used to leave dead databases behind.
  if [ ! -d "$STATE" ] && [ "$has_db" = 0 ]; then
    log "nothing to stop for $REPO"
    return 0
  fi
  stop_all
  rm -f "$STATE/public"
  if [ "$keep" = 1 ]; then
    log "stopped; database kept in container $PG_CONTAINER for the next \`up\`$why"
    return 0
  fi
  if [ "$has_db" = 1 ]; then
    docker rm -f -v "$PG_CONTAINER" >/dev/null
    log "removed container $PG_CONTAINER and its volume"
    remove_image_if_unused
  elif [ "$docker_up" = 0 ]; then
    log "Docker is not running, so container $PG_CONTAINER may still exist; run \`down\` again once Docker is up"
  fi
  if [ "$PURGE" = 1 ]; then
    case $STATE in "$STATE_ROOT"/?*) rm -rf "$STATE" ;; esac
    log "removed $STATE"
  elif [ -d "$STATE" ]; then
    log "kept $STATE (logs, keys, and the account passwords the next \`up\` reuses)"
  fi
}

# A preview whose checkout was deleted before anyone ran `down` (a removed
# worktree) leaves a stopped database container that no `down` can reach any
# more. Delete those, with their volumes. Running containers are never touched,
# and neither is a container whose checkout still exists: `down` there is the
# owner's call.
cmd_prune() {
  docker info >/dev/null 2>&1 || die "Docker is not running"
  local id name repo n=0
  while read -r id; do
    [ -n "$id" ] || continue
    repo=$(docker inspect -f '{{index .Config.Labels "vicoa-stack-preview"}}' "$id")
    [ -n "$repo" ] && [ -d "$repo" ] && continue
    name=$(docker inspect -f '{{.Name}}' "$id")
    # No -f: if it was started in the meantime, leave it.
    if docker rm -v "$id" >/dev/null; then
      log "removed ${name#/} (checkout ${repo:-unknown} is gone)"
      n=$((n + 1))
    fi
  done < <(docker ps -aq --filter label=vicoa-stack-preview \
    --filter status=exited --filter status=created --filter status=dead)
  log "pruned $n preview database(s)"
  remove_image_if_unused
}

db_status() {
  local out
  if out=$(docker container inspect -f '{{.State.Status}}' "$PG_CONTAINER" 2>&1); then
    echo "$out"
  else
    case $out in *"No such container"* | *"No such object"*) echo gone ;; *) echo no-answer ;; esac
  fi
}

# Two looks in a row ride out a container between states; paused or restarting
# is someone's choice, not an abandoned stack.
cmd_watch() {
  local status misses=0
  while :; do
    sleep "$WATCH_SECONDS"
    status=$(db_status)
    case $status in
      gone | exited | dead | created) misses=$((misses + 1)) ;;
      *) misses=0 ;;
    esac
    [ "$misses" -ge 2 ] || continue
    log "$(date '+%F %T') database container $PG_CONTAINER is $status; stopping this preview"
    stop_processes
    rm -f "$STATE/public"
    [ "$(cat "$STATE/watch.pid" 2>/dev/null)" != "$$" ] || rm -f "$STATE/watch.pid" "$STATE/watch.start"
    exit 0
  done
}

case $CMD in
  up) cmd_up ;;
  status) cmd_status ;;
  env) cmd_env ;;
  token) cmd_token ;;
  seed) cmd_seed ;;
  check) cmd_check ;;
  run) cmd_run ;;
  restart) cmd_restart ;;
  down) cmd_down ;;
  prune) cmd_prune ;;
  _watch) cmd_watch ;;
esac
