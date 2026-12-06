#!/usr/bin/env bash
# Drive the mobile app on an iOS simulator this script creates, never one that
# was already there. `xcrun simctl` and `axe` (Homebrew) drive it. On Xcode 27,
# simulator automation goes through Device Hub (it replaced Simulator.app), so
# `boot` opens it in the background: without it `axe describe-ui` fails with
# "Timed out creating the simulator remote automation session". Taps and typing
# on an Xcode 27 simulator need AXe 2 or later (1.8 reports success and nothing
# happens); set AXE to its path if the one on PATH is older.
#
#   ios.sh boot                       # create + boot a simulator (newest iOS runtime, an iPhone)
#   ios.sh build --url URL [--env-json FILE]
#                                     # debug simulator build of the checkout's apps/mobile, pointed
#                                     # at URL (a stack-preview: http://127.0.0.1:<port>)
#   ios.sh install                    # fresh install (Keychain reset) and launch
#   ios.sh doctor                     # read-only: simulator, app, backend, disk
#   ios.sh udid                       # the simulator's UDID, for axe: $AXE tap --label X --udid "$(ios.sh udid)"
#   ios.sh tree                       # the accessibility tree (labels, frames) as JSON
#   ios.sh shot NAME [--out DIR]      # screenshot to DIR/NAME.png (default: the state dir)
#   ios.sh show                       # open Device Hub to watch
#   ios.sh down                       # shut down and delete the simulator this script created
#   ios.sh clean                      # delete the build's private DerivedData and module cache
#
#   --repo DIR   the checkout (default: the git checkout of the current directory)
#
# The build needs SUPABASE_URL / SUPABASE_ANON_KEY (the app signs in with
# Supabase): --env-json FILE, or both in the environment. VICOA_API_URL and
# VICOA_WS_URL come from --url. Debug builds only; a release build ignores them.
#
# The build writes only inside the checkout (apps/mobile/build/dd and
# build/modcache), never Xcode's shared DerivedData or module cache: a build that
# runs out of disk there leaves truncated modules that break every project's
# builds. A watchdog stops it below VICOA_VERIFY_BUILD_STOP_MIB free (2560).
set -euo pipefail

STATE_ROOT=${VICOA_VERIFY_STATE_ROOT:-/tmp/vicoa-verify}
AXE=${AXE:-axe}
DEVICE_HUB="$(xcode-select -p)/../Applications/DeviceHub.app"
DISK_FLOOR_GIB=${VICOA_VERIFY_DISK_FLOOR_GIB:-5}
BUILD_STOP_MIB=${VICOA_VERIFY_BUILD_STOP_MIB:-2560}

die() { echo "ios.sh: $*" >&2; exit 1; }
log() { echo "ios.sh: $*" >&2; }

CMD=${1:-}
[ $# -gt 0 ] && shift
REPO="" URL="" ENV_JSON="" OUT="" ARGS=()
while [ $# -gt 0 ]; do
  case $1 in
    --repo) REPO=${2:?--repo needs a directory}; shift 2 ;;
    --url) URL=${2:?--url needs a URL}; shift 2 ;;
    --env-json) ENV_JSON=${2:?--env-json needs a file}; shift 2 ;;
    --out) OUT=${2:?--out needs a directory}; shift 2 ;;
    -h | --help) sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) ARGS+=("$1"); shift ;;
  esac
done

[ -n "$REPO" ] || REPO=$(git rev-parse --show-toplevel 2>/dev/null) || die "not inside a git checkout; pass --repo"
REPO=$(cd "$REPO" && pwd -P)
[ -f "$REPO/apps/mobile/pubspec.yaml" ] || die "$REPO has no apps/mobile"
SLUG=$(printf '%s-%s' "$(basename "$(dirname "$REPO")")" "$(basename "$REPO")" |
  tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9-' '-')
STATE="$STATE_ROOT/ios-$SLUG"
mkdir -p "$STATE"
chmod 700 "$STATE"

udid() { cat "$STATE/udid" 2>/dev/null || true; }
need_udid() { [ -n "$(udid)" ] || die "no simulator of ours for $REPO (run: ios.sh boot)"; }
sim_state() { xcrun simctl list devices -j | python3 -c 'import json, sys
u = sys.argv[1]
for devs in json.load(sys.stdin)["devices"].values():
    for d in devs:
        if d["udid"] == u: print(d["state"]); sys.exit()
print("missing")' "$1"; }
# The commit a build comes from; "+dirty.<hash of the changes>" when apps/mobile
# has uncommitted changes, so a build of a work in progress never passes for HEAD.
mobile_rev() {
  local rev
  rev=$(git -C "$REPO" rev-parse HEAD)
  if [ -n "$(git -C "$REPO" status --porcelain -- apps/mobile)" ]; then
    rev="$rev+dirty.$( {
      git -C "$REPO" diff HEAD --binary -- apps/mobile
      (cd "$REPO" && git ls-files -o --exclude-standard -z -- apps/mobile | xargs -0 shasum)
    } | shasum | cut -c1-8)"
  fi
  echo "$rev"
}
free_gib() { df -g / | awk 'NR == 2 { print $4 }'; }
# The data volume, where builds and swap land; / is the sealed system volume.
free_mib() { df -m /System/Volumes/Data 2>/dev/null | awk 'NR == 2 { print $4 }' || df -m / | awk 'NR == 2 { print $4 }'; }
flutter_cmd() { if command -v fvm >/dev/null 2>&1 && [ -f "$REPO/apps/mobile/.fvmrc" ]; then echo "fvm flutter"; else echo flutter; fi; }
device_hub_running() { pgrep -f 'DeviceHub.app/Contents/MacOS/DeviceHub' >/dev/null 2>&1; }
ensure_device_hub() {
  [ -d "$DEVICE_HUB" ] || return 0 # Xcode 26 and older: no Device Hub, nothing to open
  device_hub_running && return 0
  open -g "$DEVICE_HUB"
  for _ in $(seq 1 30); do device_hub_running && return 0; sleep 1; done
  die "Device Hub did not start"
}
axe_major() { "$AXE" --version 2>/dev/null | head -n1 | sed -E 's/^v?([0-9]+).*/\1/'; }
ws_for() { case $1 in https://*) echo "wss://${1#https://}/ws" ;; http://*) echo "ws://${1#http://}/ws" ;; *) die "--url must start with http:// or https://" ;; esac; }

cmd_boot() {
  if [ -n "$(udid)" ] && [ "$(sim_state "$(udid)")" != missing ]; then
    log "simulator $(udid) already exists ($(sim_state "$(udid)"))"
  else
    local pick runtime devtype
    pick=$(xcrun simctl list -j runtimes devicetypes | python3 -c 'import json, sys
d = json.load(sys.stdin)
rts = [r for r in d["runtimes"] if r.get("isAvailable") and r.get("platform") == "iOS"]
# The general runtime of the newest version (a device-specific one lists few types).
rts.sort(key=lambda r: ([int(x) for x in r["version"].split(".")], len(r.get("supportedDeviceTypes", []))))
rt = rts[-1]
# The newest iPhone: highest minRuntimeVersion, a Pro when there is one.
min_rt = {t["identifier"]: t.get("minRuntimeVersion", 0) for t in d["devicetypes"]}
phones = [t for t in rt["supportedDeviceTypes"] if t.get("productFamily") == "iPhone"]
phones.sort(key=lambda t: (min_rt.get(t["identifier"], 0), t["name"].endswith(" Pro")))
print(rt["identifier"], phones[-1]["identifier"])')
    runtime=${pick% *} devtype=${pick#* }
    xcrun simctl create "verify-$SLUG" "$devtype" "$runtime" >"$STATE/udid"
    log "created simulator $(udid) ($devtype, $runtime)"
  fi
  if [ "$(sim_state "$(udid)")" != Booted ]; then
    xcrun simctl boot "$(udid)"
  fi
  xcrun simctl bootstatus "$(udid)" -b >/dev/null
  ensure_device_hub
  udid
}

cmd_build() {
  [ -n "$URL" ] || die "build needs --url (the stack-preview URL)"
  local ws defines=() free
  ws=$(ws_for "$URL")
  free=$(free_gib)
  [ "$free" -ge "$DISK_FLOOR_GIB" ] || die "only ${free} GiB free (floor ${DISK_FLOOR_GIB} GiB); a simulator build needs several. Free space first."
  if [ -n "$ENV_JSON" ]; then
    [ -f "$ENV_JSON" ] || die "--env-json $ENV_JSON does not exist"
    defines+=("--dart-define-from-file=$(cd "$(dirname "$ENV_JSON")" && pwd -P)/$(basename "$ENV_JSON")")
  else
    [ -n "${SUPABASE_URL:-}" ] && [ -n "${SUPABASE_ANON_KEY:-}" ] ||
      die "build needs --env-json FILE or SUPABASE_URL and SUPABASE_ANON_KEY in the environment"
    defines+=("--dart-define=SUPABASE_URL=$SUPABASE_URL" "--dart-define=SUPABASE_ANON_KEY=$SUPABASE_ANON_KEY")
  fi
  defines+=("--dart-define=VICOA_API_URL=$URL" "--dart-define=VICOA_WS_URL=$ws")
  local mob="$REPO/apps/mobile" pid status=0 stopped=0
  log "building apps/mobile for the simulator against $URL (log: $STATE/build.log)"
  # Flutter writes the defines into the Xcode config and installs the pods; xcodebuild builds.
  (cd "$mob" && $(flutter_cmd) pub get >"$STATE/build.log" 2>&1 &&
    $(flutter_cmd) build ios --simulator --debug --config-only "${defines[@]}" >>"$STATE/build.log" 2>&1) ||
    { tail -n 30 "$STATE/build.log" >&2; die "build failed (log: $STATE/build.log)"; }
  (cd "$mob/ios" && exec xcodebuild -workspace Runner.xcworkspace -scheme Runner -configuration Debug \
    -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' ARCHS="$(uname -m)" \
    -derivedDataPath "$mob/build/dd" MODULE_CACHE_DIR="$mob/build/modcache" \
    build >>"$STATE/build.log" 2>&1) &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$(free_mib)" -lt "$BUILD_STOP_MIB" ]; then
      stopped=1
      kill "$pid" 2>/dev/null || true
      break
    fi
    sleep 5
  done
  wait "$pid" || status=$?
  [ "$stopped" = 0 ] || die "stopped the build: under ${BUILD_STOP_MIB} MiB free. Run: ios.sh clean, free space, build again."
  [ "$status" = 0 ] || { grep -E 'error:|\*\* BUILD FAILED' "$STATE/build.log" | tail -n 20 >&2; die "build failed (log: $STATE/build.log)"; }
  local app="$mob/build/dd/Build/Products/Debug-iphonesimulator/Runner.app"
  [ -d "$app" ] || die "no $app after the build"
  printf '%s\n' "$app" >"$STATE/app"
  printf '%s\n' "$URL" >"$STATE/url"
  mobile_rev >"$STATE/built_sha"
  log "built $(cat "$STATE/built_sha") -> $app"
}

bundle_id() { /usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$(cat "$STATE/app")/Info.plist"; }

cmd_install() {
  need_udid
  [ -s "$STATE/app" ] || die "nothing built (run: ios.sh build --url URL)"
  local bid
  bid=$(bundle_id)
  xcrun simctl terminate "$(udid)" "$bid" >/dev/null 2>&1 || true
  xcrun simctl uninstall "$(udid)" "$bid" >/dev/null 2>&1 || true
  # A reinstall keeps the Keychain (and with it a signed-in session) unless reset.
  xcrun simctl keychain "$(udid)" reset
  xcrun simctl install "$(udid)" "$(cat "$STATE/app")"
  date -u +%Y-%m-%dT%H:%M:%SZ >"$STATE/launched_at"
  xcrun simctl launch "$(udid)" "$bid" >/dev/null
  log "installed and launched $bid on $(udid)"
}

cmd_doctor() {
  local status=ok items=() url code
  items+=("repo=$REPO")
  if [ -z "$(udid)" ]; then
    items+=("simulator=none"); status=error
  else
    items+=("simulator=$(udid) ($(sim_state "$(udid)"))")
    [ "$(sim_state "$(udid)")" = Booted ] || status=error
  fi
  if [ -s "$STATE/app" ]; then
    items+=("built=$(cat "$STATE/built_sha")" "head=$(mobile_rev)")
    [ "$(cat "$STATE/built_sha")" = "$(mobile_rev)" ] || status=error
    case $(cat "$STATE/built_sha") in *+dirty.*) items+=("dirty: built from uncommitted changes; fine for a self-check, never for a verdict") ;; esac
    if [ -n "$(udid)" ] && xcrun simctl get_app_container "$(udid)" "$(bundle_id)" >/dev/null 2>&1; then
      items+=("installed=yes")
    else
      items+=("installed=no"); status=error
    fi
    url=$(cat "$STATE/url")
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$url/sign-in" 2>/dev/null || true)
    items+=("backend=$url (sign-in page ${code:-000})")
    [ "$code" = 200 ] || status=error
    case $url in *api.vicoa.ai* | *agents.vicoa.ai*) items+=("PRODUCTION backend: never verify against it"); status=error ;; esac
    # A debug build keeps its Dart kernel; a compile-time URL appears in it verbatim.
    if LC_ALL=C grep -q -a -F "$url" "$(cat "$STATE/app")/Frameworks/App.framework/flutter_assets/kernel_blob.bin" 2>/dev/null; then
      items+=("compiled_url=yes")
    else
      items+=("compiled_url=no: the app was built without VICOA_API_URL=$url"); status=error
    fi
  else
    items+=("built=no (run: ios.sh build --url URL)"); status=error
  fi
  if [ -d "$DEVICE_HUB" ]; then
    if device_hub_running; then items+=("device_hub=running"); else items+=("device_hub=stopped"); status=error; fi
  fi
  if command -v "$AXE" >/dev/null 2>&1; then
    items+=("axe=$("$AXE" --version 2>/dev/null | head -n1)")
    if [ -d "$DEVICE_HUB" ] && [ "$(axe_major)" -lt 2 ] 2>/dev/null; then
      items+=("input=read-only: AXe older than 2 on Xcode 27, taps and typing do nothing")
    fi
  else
    items+=("axe=missing"); status=error
  fi
  items+=("disk_free_gib=$(free_gib)")
  echo "status: $status"
  printf '  %s\n' "${items[@]}"
  [ "$status" = ok ]
}

# Right after a launch describe-ui can return nothing; a second try a moment later works.
cmd_tree() {
  need_udid
  ensure_device_hub
  local out _
  for _ in 1 2 3; do
    out=$("$AXE" describe-ui --udid "$(udid)" 2>/dev/null) && [ -n "$out" ] && { printf '%s\n' "$out"; return 0; }
    sleep 2
  done
  "$AXE" describe-ui --udid "$(udid)"
}

cmd_shot() {
  need_udid
  local name=${ARGS[0]:?shot needs a NAME} dir=${OUT:-$STATE/shots}
  mkdir -p "$dir"
  xcrun simctl io "$(udid)" screenshot "$dir/$name.png" >/dev/null 2>&1
  echo "$dir/$name.png"
}

cmd_show() { open "$DEVICE_HUB"; }

cmd_clean() {
  rm -rf "$REPO/apps/mobile/build/dd" "$REPO/apps/mobile/build/modcache"
  rm -f "$STATE/app" "$STATE/built_sha" "$STATE/url"
  log "deleted the build's DerivedData and module cache in $REPO/apps/mobile/build"
}

cmd_down() {
  local u
  u=$(udid)
  if [ -z "$u" ]; then log "no simulator of ours for $REPO"; return 0; fi
  if [ "$(sim_state "$u")" != missing ]; then
    xcrun simctl shutdown "$u" >/dev/null 2>&1 || true
    xcrun simctl delete "$u"
    log "deleted simulator $u"
  fi
  rm -f "$STATE/udid" "$STATE/launched_at"
}

case $CMD in
  boot) cmd_boot ;;
  build) cmd_build ;;
  install) cmd_install ;;
  doctor) cmd_doctor ;;
  udid) need_udid; udid ;;
  tree) cmd_tree ;;
  shot) cmd_shot ;;
  show) cmd_show ;;
  down) cmd_down ;;
  clean) cmd_clean ;;
  *) sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
