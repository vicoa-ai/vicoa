#!/usr/bin/env bash
# Run this checkout's dev stack in one terminal: Postgres, backend and server
# (backend/dev-start.sh), the web app (apps/web, next dev) and a machine daemon
# signed in to that backend. Every line is prefixed with the process it came
# from. Ctrl-C, or closing the terminal, stops everything this script started,
# Postgres included.
#
#   scripts/dev-up.sh [--web-port N] [--no-daemon] [--reset-db]
#   scripts/dev-up.sh --prod [--web-port N]
#
#   --web-port  port for the web app (default 3000)
#   --no-daemon backend and web only
#   --reset-db  start from an empty database (passed to dev-start.sh)
#   --prod      only the web app, signed in to the hosted service: your real
#               sessions, drawn by this checkout. For a change that is web only;
#               needs the hosted service's Supabase settings in apps/web/.env.
#
# A backend already answering on 8000 and 8080 (another checkout's, say) is
# used as it is, and so is a daemon already running for it; neither is stopped
# on the way out, nor is that backend's Postgres. dev-start.sh runs Docker with
# sudo, so the script asks for your password once up front.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
WEB_PORT=3000
DAEMON=1
PROD=0
RESET_DB=
BACKEND_URL=http://localhost:8000
SERVER_URL=http://localhost:8080
PROD_BACKEND_URL=https://api.vicoa.ai
PROD_WS_URL=wss://agents.vicoa.ai/ws
LOG_DIR="${TMPDIR:-/tmp}"; LOG_DIR="${LOG_DIR%/}/vicoa-dev-up"
DB_CONTAINER=agent-dashboard-db-dev
STARTED_DB=0

usage() {
  sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d' | sed 's/^# \{0,1\}//'
  exit "${1:-0}"
}

die() {
  echo "dev-up: $*" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  case $1 in
    --web-port) WEB_PORT=${2:?--web-port needs a port}; shift 2 ;;
    --no-daemon) DAEMON=0; shift ;;
    --reset-db) RESET_DB=--reset-db; shift ;;
    --prod) PROD=1; shift ;;
    -h | --help) usage ;;
    *) echo "dev-up: unknown option $1" >&2; usage 2 ;;
  esac
done

listening() { lsof -nP -iTCP:"$1" -sTCP:LISTEN -t >/dev/null 2>&1; }

wait_for_port() {
  local port=$1 name=$2 tries=${3:-120}
  for _ in $(seq "$tries"); do
    listening "$port" && return 0
    sleep 1
  done
  die "$name did not come up on port $port (log: $LOG_DIR/$name.log)"
}

tag_and_log() {
  local name=$1 colour=$2
  tee -a "$LOG_DIR/$name.log" | sed -u "s/^/$(printf '\033[%sm' "$colour")[$name]$(printf '\033[0m') /"
}

descendants() {
  local child
  for child in $(pgrep -P "$1"); do
    descendants "$child"
    echo "$child"
  done
}

db_running() { sudo -n docker ps -q -f "name=^${DB_CONTAINER}\$" 2>/dev/null | grep -q .; }

keep_sudo_for_cleanup() {
  while sleep 60; do sudo -n true 2>/dev/null || exit; done
}

# Not backend/dev-stop.sh, which also kills whatever holds 8000 and 8080.
stop_db() {
  if ! sudo -n true 2>/dev/null; then
    echo "dev-up: Postgres may still be running; stop it with: sudo docker stop $DB_CONTAINER" >&2
  elif db_running; then
    echo "dev-up: stopping Postgres ($DB_CONTAINER)" >&2
    sudo -n docker stop "$DB_CONTAINER" >/dev/null
  fi
}

# Background jobs of a script ignore Ctrl-C, so each process this script
# started, and everything under it (next dev under pnpm, uvicorn under
# dev-start.sh), is stopped by PID.
PIDS=()
cleanup() {
  trap - INT TERM HUP EXIT
  # After a closed terminal a write can fail; the rest must still run.
  set +e
  if [ ${#PIDS[@]} -gt 0 ]; then
    local all=() pid child
    for pid in "${PIDS[@]}"; do
      while read -r child; do all+=("$child"); done < <(descendants "$pid")
      all+=("$pid")
    done
    echo "dev-up: stopping ${all[*]}" >&2
    kill -TERM "${all[@]}" 2>/dev/null
    wait 2>/dev/null
  fi
  [ "$STARTED_DB" = 1 ] && stop_db
}
trap cleanup INT TERM HUP EXIT

mkdir -p "$LOG_DIR"
: >"$LOG_DIR/web.log"
listening "$WEB_PORT" && die "port $WEB_PORT is taken (another web app?); pass --web-port 3002"
PNPM=$(command -v pnpm || true)
[ -n "$PNPM" ] || die "pnpm not found on PATH"

if [ "$PROD" = 0 ]; then
  if listening 8000 && listening 8080; then
    echo "dev-up: a backend is already up on 8000/8080; using it" >&2
  elif listening 8000 || listening 8080; then
    die "only one of ports 8000/8080 is taken; stop what holds it first"
  else
    [ -x "$ROOT/backend/.venv/bin/python" ] || die "no backend/.venv: cd backend && make dev-install"
    sudo -v
    db_running && die "Postgres ($DB_CONTAINER) is running with no backend on 8000/8080; stop it first: sudo docker stop $DB_CONTAINER"
    keep_sudo_for_cleanup &
    PIDS+=($!)
    STARTED_DB=1
    : >"$LOG_DIR/backend.log"
    (
      cd "$ROOT/backend"
      # shellcheck disable=SC1091 # the venv's activate script exists only after make dev-install
      source .venv/bin/activate
      exec ./dev-start.sh $RESET_DB
    ) > >(tag_and_log backend 34) 2>&1 &
    PIDS+=($!)
    wait_for_port 8000 backend
    wait_for_port 8080 backend
  fi
fi

[ -d "$ROOT/apps/web/node_modules" ] || (cd "$ROOT/apps/web" && "$PNPM" install --frozen-lockfile)
(
  cd "$ROOT/apps/web"
  if [ "$PROD" = 1 ]; then
    export NEXT_PUBLIC_BACKEND_API_URL=$PROD_BACKEND_URL NEXT_PUBLIC_VICOA_WS_URL=$PROD_WS_URL
  fi
  exec "$PNPM" dev --port "$WEB_PORT"
) > >(tag_and_log web 32) 2>&1 &
PIDS+=($!)
wait_for_port "$WEB_PORT" web

if [ "$PROD" = 0 ] && [ "$DAEMON" = 1 ]; then
  if pgrep -f "vicoa daemon.*--base-url $SERVER_URL" >/dev/null; then
    echo "dev-up: a daemon for $SERVER_URL is already running; using it" >&2
  else
    : >"$LOG_DIR/daemon.log"
    (
      # A shell opened inside a Vicoa session carries that session's key and
      # ids; the daemon would take them for its own.
      for var in $(env | sed -n 's/^\(VICOA_[A-Z_]*\)=.*/\1/p'); do unset "$var"; done
      # The daemon's folder is where a new session starts by default.
      cd "$HOME"
      exec "$ROOT/backend/.venv/bin/vicoa" daemon --base-url "$SERVER_URL" --auth-url "http://localhost:$WEB_PORT"
    ) > >(tag_and_log daemon 35) 2>&1 </dev/null &
    PIDS+=($!)
  fi
fi

echo "dev-up: web app at http://localhost:$WEB_PORT$([ "$PROD" = 1 ] && echo ' (hosted service)')" >&2
[ "$PROD" = 0 ] && echo "dev-up: backend $BACKEND_URL, server $SERVER_URL" >&2
echo "dev-up: logs in $LOG_DIR; Ctrl-C stops everything" >&2
wait
