#!/usr/bin/env bash
# Drive the mobile app on an Android emulator this script starts. The emulator
# runs an existing AVD read-only (-read-only: nothing is saved to the AVD, and
# it can run beside its owner's instance) on a console port of its own.
#
#   android.sh boot [--avd NAME] [--window]
#                                     # start the emulator (headless unless --window)
#   android.sh build --url URL [--env-json FILE] [--google-services FILE]
#                                     # debug APK of the checkout's apps/mobile, pointed at URL
#   android.sh install                # fresh install (data cleared) and launch
#   android.sh doctor                 # read-only: emulator, app, backend, disk
#   android.sh serial                 # the adb serial, for raw adb calls
#   android.sh tree                   # the screen's view hierarchy (uiautomator XML)
#   android.sh tap X Y                # tap at pixel X,Y (bounds come from `tree`)
#   android.sh text "STRING" | -     # type into the focused field (- reads stdin)
#   android.sh key KEYCODE            # e.g. KEYCODE_BACK, KEYCODE_ENTER
#   android.sh shot NAME [--out DIR]  # screenshot to DIR/NAME.png (default: the state dir)
#   android.sh down                   # stop the emulator this script started
#   android.sh clean                  # delete the APK build
#
#   --repo DIR   the checkout (default: the git checkout of the current directory)
#
# The app maps localhost and 127.0.0.1 in --url to 10.0.2.2, the emulator's
# route to the host. The open tree has no android/app/google-services.json
# (gitignored); pass one with --google-services: it is copied in for the build
# and removed after it.
set -euo pipefail

STATE_ROOT=${VICOA_VERIFY_STATE_ROOT:-/tmp/vicoa-verify}
DISK_FLOOR_GIB=${VICOA_VERIFY_DISK_FLOOR_GIB:-5}
SDK=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}
ADB="$SDK/platform-tools/adb"
EMULATOR="$SDK/emulator/emulator"

die() { echo "android.sh: $*" >&2; exit 1; }
log() { echo "android.sh: $*" >&2; }

CMD=${1:-}
[ $# -gt 0 ] && shift
REPO="" URL="" ENV_JSON="" GSERVICES="" OUT="" AVD="" WINDOW=0 ARGS=()
while [ $# -gt 0 ]; do
  case $1 in
    --repo) REPO=${2:?--repo needs a directory}; shift 2 ;;
    --url) URL=${2:?--url needs a URL}; shift 2 ;;
    --env-json) ENV_JSON=${2:?--env-json needs a file}; shift 2 ;;
    --google-services) GSERVICES=${2:?--google-services needs a file}; shift 2 ;;
    --out) OUT=${2:?--out needs a directory}; shift 2 ;;
    --avd) AVD=${2:?--avd needs a name}; shift 2 ;;
    --window) WINDOW=1; shift ;;
    -h | --help) sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) ARGS+=("$1"); shift ;;
  esac
done

[ -x "$ADB" ] || die "no adb at $ADB (set ANDROID_HOME)"
[ -n "$REPO" ] || REPO=$(git rev-parse --show-toplevel 2>/dev/null) || die "not inside a git checkout; pass --repo"
REPO=$(cd "$REPO" && pwd -P)
[ -f "$REPO/apps/mobile/pubspec.yaml" ] || die "$REPO has no apps/mobile"
SLUG=$(printf '%s-%s' "$(basename "$(dirname "$REPO")")" "$(basename "$REPO")" |
  tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9-' '-')
STATE="$STATE_ROOT/android-$SLUG"
mkdir -p "$STATE"
chmod 700 "$STATE"

serial() { cat "$STATE/serial" 2>/dev/null || true; }
need_serial() { [ -n "$(serial)" ] || die "no emulator of ours for $REPO (run: android.sh boot)"; }
adbs() { "$ADB" -s "$(serial)" "$@"; }
online() { [ -n "$(serial)" ] && [ "$("$ADB" -s "$(serial)" get-state 2>/dev/null)" = device ]; }
booted() { online && [ "$(adbs shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; }
pid_alive() { [ -s "$STATE/emulator.pid" ] && kill -0 "$(cat "$STATE/emulator.pid")" 2>/dev/null; }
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
flutter_cmd() { if command -v fvm >/dev/null 2>&1 && [ -f "$REPO/apps/mobile/.fvmrc" ]; then echo "fvm flutter"; else echo flutter; fi; }
ws_for() { case $1 in https://*) echo "wss://${1#https://}/ws" ;; http://*) echo "ws://${1#http://}/ws" ;; *) die "--url must start with http:// or https://" ;; esac; }
package_id() { sed -n -E 's/^[[:space:]]*applicationId[[:space:]]+"([^"]+)".*/\1/p' "$REPO/apps/mobile/android/app/build.gradle" | head -n1; }

cmd_boot() {
  if pid_alive && booted; then log "emulator $(serial) already running"; serial; return 0; fi
  [ -x "$EMULATOR" ] || die "no emulator at $EMULATOR"
  [ -n "$AVD" ] || AVD=$("$EMULATOR" -list-avds 2>/dev/null | head -n1)
  [ -n "$AVD" ] || die "no AVD on this machine; create one in Android Studio (Device Manager)"
  local port=""
  for p in $(seq 5600 2 5680); do
    if ! lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1 && ! lsof -nP -iTCP:"$((p + 1))" -sTCP:LISTEN >/dev/null 2>&1; then
      port=$p; break
    fi
  done
  [ -n "$port" ] || die "no free emulator port in 5600-5680"
  local flags=(-avd "$AVD" -read-only -no-snapshot-save -no-boot-anim -no-audio -port "$port")
  [ "$WINDOW" = 1 ] || flags+=(-no-window)
  nohup "$EMULATOR" "${flags[@]}" >"$STATE/emulator.log" 2>&1 &
  echo $! >"$STATE/emulator.pid"
  echo "emulator-$port" >"$STATE/serial"
  log "starting $AVD read-only as $(serial) (pid $(cat "$STATE/emulator.pid"), log $STATE/emulator.log)"
  for _ in $(seq 1 240); do
    booted && break
    pid_alive || { tail -n 20 "$STATE/emulator.log" >&2; die "the emulator exited"; }
    sleep 1
  done
  booted || die "$(serial) did not finish booting in 240 s (log: $STATE/emulator.log)"
  # Booted is not usable: wake the screen, drop the lock screen, and wait until
  # the view hierarchy can be read (right after boot uiautomator returns
  # "null root node").
  adbs shell input keyevent KEYCODE_WAKEUP
  adbs shell wm dismiss-keyguard
  for _ in $(seq 1 30); do
    adbs exec-out uiautomator dump /dev/tty 2>/dev/null | grep -q '<hierarchy' && { serial; return 0; }
    sleep 2
  done
  die "$(serial) booted, but its screen could not be read within 60 s"
}

cmd_build() {
  [ -n "$URL" ] || die "build needs --url (the stack-preview URL)"
  local ws defines=() free gs="$REPO/apps/mobile/android/app/google-services.json" copied=0 ok=1
  ws=$(ws_for "$URL")
  free=$(free_gib)
  [ "$free" -ge "$DISK_FLOOR_GIB" ] || die "only ${free} GiB free (floor ${DISK_FLOOR_GIB} GiB). Free space first."
  if [ -n "$GSERVICES" ]; then
    [ -f "$GSERVICES" ] || die "--google-services $GSERVICES does not exist"
    git -C "$REPO" check-ignore -q "$gs" || die "$gs is not gitignored here; not copying a config into a tracked path"
    # Copied for this build only and removed after it: the APK carries it.
    if [ ! -f "$gs" ]; then cp "$GSERVICES" "$gs"; copied=1; fi
  fi
  [ -f "$gs" ] || die "the build needs android/app/google-services.json: pass --google-services FILE"
  if [ -n "$ENV_JSON" ]; then
    [ -f "$ENV_JSON" ] || die "--env-json $ENV_JSON does not exist"
    defines+=("--dart-define-from-file=$(cd "$(dirname "$ENV_JSON")" && pwd -P)/$(basename "$ENV_JSON")")
  else
    [ -n "${SUPABASE_URL:-}" ] && [ -n "${SUPABASE_ANON_KEY:-}" ] ||
      die "build needs --env-json FILE or SUPABASE_URL and SUPABASE_ANON_KEY in the environment"
    defines+=("--dart-define=SUPABASE_URL=$SUPABASE_URL" "--dart-define=SUPABASE_ANON_KEY=$SUPABASE_ANON_KEY")
  fi
  defines+=("--dart-define=VICOA_API_URL=$URL" "--dart-define=VICOA_WS_URL=$ws")
  log "building a debug APK against $URL (log: $STATE/build.log)"
  (cd "$REPO/apps/mobile" && $(flutter_cmd) pub get >"$STATE/build.log" 2>&1 &&
    $(flutter_cmd) build apk --debug "${defines[@]}" >>"$STATE/build.log" 2>&1) || ok=0
  [ "$copied" = 0 ] || rm -f "$gs"
  [ "$ok" = 1 ] || { tail -n 30 "$STATE/build.log" >&2; die "build failed (log: $STATE/build.log)"; }
  local apk="$REPO/apps/mobile/build/app/outputs/flutter-apk/app-debug.apk"
  [ -f "$apk" ] || die "no $apk after the build"
  printf '%s\n' "$apk" >"$STATE/apk"
  printf '%s\n' "$URL" >"$STATE/url"
  mobile_rev >"$STATE/built_sha"
  log "built $(cat "$STATE/built_sha") -> $apk"
}

cmd_install() {
  need_serial
  booted || die "$(serial) is not booted"
  [ -s "$STATE/apk" ] || die "nothing built (run: android.sh build --url URL)"
  local pkg
  pkg=$(package_id)
  adbs uninstall "$pkg" >/dev/null 2>&1 || true
  adbs install -r "$(cat "$STATE/apk")" >/dev/null
  adbs shell monkey -p "$pkg" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
  log "installed and launched $pkg on $(serial)"
}

cmd_doctor() {
  local status=ok items=() url code pkg hits
  items+=("repo=$REPO")
  if [ -z "$(serial)" ]; then
    items+=("emulator=none"); status=error
  elif booted; then
    items+=("emulator=$(serial) (booted, pid $(cat "$STATE/emulator.pid" 2>/dev/null))")
  else
    items+=("emulator=$(serial) (not booted)"); status=error
  fi
  if [ -s "$STATE/apk" ]; then
    items+=("built=$(cat "$STATE/built_sha")" "head=$(mobile_rev)")
    [ "$(cat "$STATE/built_sha")" = "$(mobile_rev)" ] || status=error
    case $(cat "$STATE/built_sha") in *+dirty.*) items+=("dirty: built from uncommitted changes; fine for a self-check, never for a verdict") ;; esac
    pkg=$(package_id)
    if booted && adbs shell pm path "$pkg" 2>/dev/null | grep -q '^package:'; then
      items+=("installed=$pkg")
    else
      items+=("installed=no"); status=error
    fi
    url=$(cat "$STATE/url")
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$url/sign-in" 2>/dev/null || true)
    items+=("backend=$url (sign-in page ${code:-000})")
    [ "$code" = 200 ] || status=error
    case $url in *api.vicoa.ai* | *agents.vicoa.ai*) items+=("PRODUCTION backend: never verify against it"); status=error ;; esac
    # A debug build keeps its Dart kernel; a compile-time URL appears in it verbatim.
    # grep -c reads to the end: grep -q would exit early and fail the pipe (pipefail).
    hits=$(unzip -p "$(cat "$STATE/apk")" assets/flutter_assets/kernel_blob.bin 2>/dev/null | LC_ALL=C grep -c -a -F "$url" || true)
    if [ "${hits:-0}" -gt 0 ]; then
      items+=("compiled_url=yes")
    else
      items+=("compiled_url=no: the app was built without VICOA_API_URL=$url"); status=error
    fi
  else
    items+=("built=no (run: android.sh build --url URL)"); status=error
  fi
  items+=("disk_free_gib=$(free_gib)")
  echo "status: $status"
  printf '  %s\n' "${items[@]}"
  [ "$status" = ok ]
}

cmd_tree() { need_serial; adbs exec-out uiautomator dump /dev/tty | sed 's/UI hierchary dumped to: \/dev\/tty$//'; }
cmd_tap() { need_serial; adbs shell input tap "${ARGS[0]:?tap needs X}" "${ARGS[1]:?tap needs Y}"; }
# The argument, or stdin with `-` (keeps a password out of the process list).
# `input text` runs in the device's shell, fed on stdin: quoted there, %s for a space.
cmd_text() {
  need_serial
  local s=${ARGS[0]:?text needs a STRING, or - to read stdin} q="'\''"
  [ "$s" != - ] || s=$(cat)
  s=${s// /%s}
  printf "input text '%s'\n" "${s//\'/$q}" | adbs shell
}
cmd_key() { need_serial; adbs shell input keyevent "${ARGS[0]:?key needs a KEYCODE}"; }

cmd_shot() {
  need_serial
  local name=${ARGS[0]:?shot needs a NAME} dir=${OUT:-$STATE/shots}
  mkdir -p "$dir"
  adbs exec-out screencap -p >"$dir/$name.png"
  echo "$dir/$name.png"
}

cmd_clean() {
  rm -rf "$REPO/apps/mobile/build/app"
  rm -f "$STATE/apk" "$STATE/built_sha" "$STATE/url"
  log "deleted the APK build in $REPO/apps/mobile/build/app"
}

cmd_down() {
  if [ -z "$(serial)" ]; then log "no emulator of ours for $REPO"; return 0; fi
  online && adbs emu kill >/dev/null 2>&1 || true
  for _ in $(seq 1 20); do pid_alive || break; sleep 1; done
  if pid_alive; then kill "$(cat "$STATE/emulator.pid")" 2>/dev/null || true; fi
  log "stopped $(serial)"
  rm -f "$STATE/serial" "$STATE/emulator.pid"
}

case $CMD in
  boot) cmd_boot ;;
  build) cmd_build ;;
  install) cmd_install ;;
  doctor) cmd_doctor ;;
  serial) need_serial; serial ;;
  tree) cmd_tree ;;
  tap) cmd_tap ;;
  text) cmd_text ;;
  key) cmd_key ;;
  shot) cmd_shot ;;
  down) cmd_down ;;
  clean) cmd_clean ;;
  *) sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
