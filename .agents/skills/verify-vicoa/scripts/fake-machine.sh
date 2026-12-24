#!/usr/bin/env bash
# Extra machines for a local stack-preview, to verify machine, usage and
# liveness UI. Each one is the checkout's own daemon under a name of its own,
# with an empty HOME, made-up agent sign-ins and made-up vendor usage answers.
# A fake never reads this Mac's Keychain, gh login or agent binaries, and never
# reaches past loopback. Fakes cannot run sessions: their agents are stubs.
#
#   fake-machine.sh up NAME [--local] [--agents LIST] [--drop-cap CAP]... [--client DIR] [SPEC...]
#   fake-machine.sh usage NAME SPEC...        # replace what NAME's vendors answer
#   fake-machine.sh usage NAME --file FILE    # raw answers, see below
#   fake-machine.sh version NAME AGENT=INSTALLED[/LATEST]...   # what the CLI says, and the newest release
#   fake-machine.sh calls NAME                # the vendor calls NAME made, one JSON line each
#   fake-machine.sh requests NAME             # the usage requests NAME got from clients, the same way
#   fake-machine.sh stop NAME                 # SIGTERM
#   fake-machine.sh kill NAME                 # SIGKILL, a crash
#   fake-machine.sh ls
#   fake-machine.sh down                      # stop every fake of this preview
#
#   SPEC        PROVIDER=SESSION[/WEEKLY][@ACCOUNT][~SECONDS] or PROVIDER=off, for
#               claude, codex or copilot. SESSION and WEEKLY are percent used;
#               WEEKLY defaults to half of SESSION, copilot takes one monthly
#               figure. ACCOUNT (default: NAME) is who the machine is signed in as:
#               machines given the same one share its ids, email (ACCOUNT@example.com)
#               and reset times. ~SECONDS delays the answer (past the daemon's
#               timeout it fails as a timeout). off: signed in, vendor answers 401.
#               A provider left out has no sign-in on that machine.
#   --file      {"claude": {"status": 200, "body": {...vendor JSON...}}, ...}
#   --agents    agents the machine has installed (default: the providers the SPECs
#               name). The app asks a machine for usage only of installed agents.
#               An agent is installed while bin/AGENT exists in the machine's
#               folder: add or delete the file to install or remove one.
#               `version` changes a running machine's stub: its update takes a few
#               seconds and lands on LATEST. The daemon remembers a release for an
#               hour, so set versions before the app first asks.
#   --drop-cap  a capability the machine leaves out, to act as an older daemon
#   --local     also serve the desktop app's local endpoint, as the daemon the
#               desktop shell starts does; a desktop preview's `check` then uses
#               this machine as its own. One per preview: the last one started.
#   --repo DIR  checkout whose preview to join (default: $PREVIEW_REPO, else this checkout)
#   --client DIR  run the daemon from another checkout (a release, for compat)
#               against that preview; default: the preview's own checkout
#
# On a preview started with `--auth supabase` the machines belong to the
# verification account: run account.sh once before the first `up`, with the same
# VERIFY_SUPABASE_EMAIL and VERIFY_SUPABASE_PASSWORD in the environment.
#
# The daemon caches usage for 30 seconds, so a `usage` change shows within 30s,
# and `calls` misses what the cache answered: count what clients ask in `requests`.
# After `stop` or `kill`, the app shows the machine offline once its last
# heartbeat is 90 seconds old.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

die() {
  echo "fake-machine: error: $*" >&2
  exit 1
}

usage() {
  sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d' | sed 's/^# \{0,1\}//'
  exit "${1:-0}"
}

CMD=${1:-}
[ $# -gt 0 ] && shift
REPO=${PREVIEW_REPO:-} AGENTS=- DROP="" FILE="" LOCAL=0 CLIENT=""
ARGS=()
while [ $# -gt 0 ]; do
  case $1 in
    --repo) REPO=${2:?--repo needs a directory}; shift 2 ;;
    --agents) AGENTS=${2?--agents needs a list}; shift 2 ;;
    --drop-cap) DROP="$DROP${DROP:+,}${2:?--drop-cap needs a capability}"; shift 2 ;;
    --file) FILE=${2:?--file needs a file}; shift 2 ;;
    --local) LOCAL=1; shift ;;
    --client) CLIENT=${2:?--client needs a checkout}; shift 2 ;;
    -h | --help) usage ;;
    *) ARGS+=("$1"); shift ;;
  esac
done
case $CMD in up | usage | version | calls | requests | stop | kill | ls | down) ;; -h | --help | help) usage ;; *) usage 2 ;; esac

if [ -z "$REPO" ]; then
  REPO=$(git rev-parse --show-toplevel 2>/dev/null) || die "not inside a git checkout; pass --repo"
fi
PREVIEW="$REPO/.agents/skills/stack-preview/scripts/stack-preview.sh"
[ -x "$PREVIEW" ] || die "$REPO has no stack-preview skill"
preview_env=$("$PREVIEW" env --repo "$REPO") || die "no preview running for $REPO (run: stack-preview.sh up --provider local)"
eval "$preview_env"
FAKES="$PREVIEW_STATE/fake"
EXTRA="$PREVIEW_STATE/extra"
DESKTOP_DAEMON=$PREVIEW_DESKTOP_DAEMON

need_name() {
  [ ${#ARGS[@]} -ge 1 ] || die "$CMD needs a machine NAME"
  NAME=${ARGS[0]}
  case $NAME in "" | *[!A-Za-z0-9_-]*) die "NAME may only use letters, digits, - and _" ;; esac
  DIR="$FAKES/$NAME"
  SPECS=("${ARGS[@]:1}")
}

pid_of() { cat "$EXTRA/fake-$1.pid" 2>/dev/null || true; }

running() { # NAME
  local pid
  pid=$(pid_of "$1")
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null &&
    [ "$(ps -p "$pid" -o lstart= 2>/dev/null)" = "$(cat "$EXTRA/fake-$1.start" 2>/dev/null)" ]
}

write_usage() {
  if [ -n "$FILE" ]; then
    [ ${#SPECS[@]} = 0 ] || die "give SPECs or --file, not both"
    "$PREVIEW_PYTHON" "$SCRIPT_DIR/fake_machine.py" usage "$DIR" --file "$FILE"
  else
    "$PREVIEW_PYTHON" "$SCRIPT_DIR/fake_machine.py" usage "$DIR" ${SPECS[@]+"${SPECS[@]}"}
  fi
}

user_token() {
  if grep -q supabase "$PREVIEW_STATE/auth" 2>/dev/null; then
    "$SCRIPT_DIR/account.sh" token --repo "$REPO"
  else
    "$PREVIEW" token owner --repo "$REPO"
  fi
}

new_api_key() {
  local token answer code
  token=$(user_token) || return 1
  answer=$(curl -s -w '\n%{http_code}' -X POST "$PREVIEW_BACKEND/api/v1/auth/api-keys" \
    -H "Authorization: Bearer $token" -H 'content-type: application/json' \
    -d "{\"name\": \"fake machine $NAME\"}") || true
  code=${answer##*$'\n'}
  if [ "$code" != 200 ]; then
    echo "fake-machine: the preview's backend answered HTTP $code: ${answer%$'\n'*}" >&2
    return 1
  fi
  printf '%s' "${answer%$'\n'*}" | "$PREVIEW_PYTHON" -c 'import json, sys; print(json.load(sys.stdin)["api_key"])'
}

signal_fake() { # NAME SIGNAL
  running "$1" || { echo "fake-machine: $1 is not running" >&2; return 0; }
  local pid
  pid=$(pid_of "$1")
  kill "-$2" -- "-$pid" 2>/dev/null || kill "-$2" "$pid"
  for _ in $(seq 1 20); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.5
  done
  kill -0 "$pid" 2>/dev/null && die "$1 (pid $pid) did not exit"
  rm -f "$EXTRA/fake-$1.pid" "$EXTRA/fake-$1.start"
  echo "fake-machine: $1 stopped"
}

write_stub() { # AGENT
  cat >"$DIR/bin/$1" <<'STUB'
#!/bin/sh
case $1 in
  --version) cat "$0.version" 2>/dev/null || echo "0.0.0 (fake)"; exit 0 ;;
  update | upgrade)
    [ -f "$0.latest" ] || { echo "no newer release" >&2; exit 1; }
    echo "Downloading $(cat "$0.latest")"
    sleep 4
    cp "$0.latest" "$0.version"
    # A new binary is how the daemon notices a new version.
    echo "# $(cat "$0.latest")" >>"$0"
    echo "Installed $(cat "$0.latest")"
    exit 0
    ;;
esac
echo "$(basename "$0") is a stub on a fake machine" >&2
exit 1
STUB
  chmod +x "$DIR/bin/$1"
}

cmd_version() {
  local spec agent versions
  for spec in "${SPECS[@]}"; do
    agent=${spec%%=*} versions=${spec#*=}
    [ "$agent" != "$spec" ] && [ -f "$DIR/bin/$agent" ] || die "bad version spec '$spec': expected AGENT=INSTALLED[/LATEST] for an agent $NAME has"
    printf '%s' "${versions%%/*}" >"$DIR/bin/$agent.version"
    rm -f "$DIR/bin/$agent.latest"
    case $versions in */*) printf '%s' "${versions#*/}" >"$DIR/bin/$agent.latest" ;; esac
    echo "# ${versions%%/*}" >>"$DIR/bin/$agent"
  done
}

cmd_up() {
  local agent spec
  need_name
  CLIENT=$(cd "${CLIENT:-$REPO}" && pwd -P)
  [ -f "$CLIENT/backend/src/vicoa/machine_daemon.py" ] || die "$CLIENT has no daemon (backend/src/vicoa)"
  running "$NAME" && die "$NAME is already running (pid $(pid_of "$NAME")); change its usage with \`usage\`, or \`stop\` it first"
  mkdir -p "$DIR/home" "$DIR/bin" "$DIR/work"
  chmod 700 "$DIR"
  rm -f "$DIR"/bin/*
  [ ${#SPECS[@]} -gt 0 ] || [ -n "$FILE" ] || SPECS=("claude=20" "codex=40")
  if [ "$AGENTS" = - ]; then
    AGENTS=""
    for spec in ${SPECS[@]+"${SPECS[@]}"}; do AGENTS="$AGENTS${AGENTS:+,}${spec%%=*}"; done
    if [ -n "$FILE" ]; then
      AGENTS=$("$PREVIEW_PYTHON" -c 'import json, sys; print(",".join(json.load(open(sys.argv[1]))))' "$FILE")
    fi
  fi
  for agent in ${AGENTS//,/ }; do
    write_stub "$agent"
  done
  write_usage
  : >"$DIR/vendor.log"
  : >"$DIR/requests.log"
  (umask 077 && new_api_key >"$DIR/key") || die "could not create an API key for $NAME"
  local local_env=() port="" nonce=""
  if [ "$LOCAL" = 1 ]; then
    port=$("$PREVIEW_PYTHON" -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
    nonce=$(openssl rand -hex 32)
    local_env=("FAKE_LOCAL_PORT=$port" "VICOA_LOCAL_NONCE=$nonce" "VICOA_LOCAL_ORIGIN=$PREVIEW_URL")
  fi
  (cd "$DIR/work" && "$PREVIEW" run "fake-$NAME" --repo "$REPO" -- \
    env -i "HOME=$DIR/home" "PATH=$DIR/bin:/usr/bin:/bin:/usr/sbin:/sbin" "LANG=${LANG:-en_US.UTF-8}" \
    "PYTHONPATH=$CLIENT/backend/src" "PYTHONUNBUFFERED=1" "VICOA_PREWARM=0" \
    "VICOA_API_KEY=$(cat "$DIR/key")" "FAKE_DIR=$DIR" "FAKE_AGENTS=$AGENTS" "FAKE_DROP_CAPS=$DROP" \
    "FAKE_BASE_URL=$PREVIEW_SERVER" "FAKE_AUTH_URL=$PREVIEW_URL" ${local_env[@]+"${local_env[@]}"} \
    "$PREVIEW_PYTHON" "$SCRIPT_DIR/fake_machine.py" daemon)
  local log="$EXTRA/fake-$NAME.log"
  for _ in $(seq 1 30); do
    grep -q "fake machine $NAME:" "$log" 2>/dev/null && break
    running "$NAME" || { tail -n 20 "$log" >&2; die "$NAME exited during startup"; }
    sleep 0.5
  done
  if [ "$LOCAL" = 1 ]; then
    for _ in $(seq 1 40); do
      curl -sf -o /dev/null "http://127.0.0.1:$port/healthz" && break
      running "$NAME" || { tail -n 20 "$log" >&2; die "$NAME exited during startup"; }
      sleep 0.5
    done
    curl -sf -o /dev/null "http://127.0.0.1:$port/healthz" || die "$NAME's local endpoint did not answer on port $port"
    (umask 077 && printf 'MACHINE=%s\nPORT=%s\nNONCE=%s\n' "$NAME" "$port" "$nonce" >"$DESKTOP_DAEMON")
    echo "fake-machine: $NAME is the desktop's own daemon (local endpoint on 127.0.0.1:$port)"
  fi
  echo "fake-machine: $NAME up (pid $(pid_of "$NAME"), agents $AGENTS, daemon from $CLIENT), log $log"
}

cmd_ls() {
  local d name
  for d in "$FAKES"/*/; do
    [ -d "$d" ] || continue
    name=$(basename "$d")
    if running "$name"; then echo "$name running pid $(pid_of "$name")"; else echo "$name stopped"; fi
  done
}

case $CMD in
  up) cmd_up ;;
  usage)
    need_name
    [ -d "$DIR" ] || die "no fake machine $NAME (run: fake-machine.sh up $NAME)"
    [ ${#SPECS[@]} -gt 0 ] || [ -n "$FILE" ] || die "usage needs SPECs or --file"
    write_usage
    echo "fake-machine: $NAME usage replaced; the app shows it within 30s"
    ;;
  version)
    need_name
    [ -d "$DIR" ] || die "no fake machine $NAME (run: fake-machine.sh up $NAME)"
    [ ${#SPECS[@]} -gt 0 ] || die "version needs AGENT=INSTALLED[/LATEST]"
    cmd_version
    ;;
  calls) need_name; cat "$DIR/vendor.log" ;;
  requests) need_name; cat "$DIR/requests.log" ;;
  stop) need_name; signal_fake "$NAME" TERM ;;
  kill) need_name; signal_fake "$NAME" KILL ;;
  ls) cmd_ls ;;
  down)
    for d in "$FAKES"/*/; do
      [ -d "$d" ] && signal_fake "$(basename "$d")" TERM
    done
    rm -f "$DESKTOP_DAEMON"
    ;;
esac
