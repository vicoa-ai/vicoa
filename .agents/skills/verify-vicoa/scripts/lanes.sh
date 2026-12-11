#!/usr/bin/env bash
# Print the verification lanes a change needs, one per line, from the paths it
# changes. Verify only these, plus any lane the task's contract names.
#
#   lanes.sh [BASE [HEAD]]         # default: the merge-base with origin/main, and HEAD
#   lanes.sh --why [BASE [HEAD]]   # also print the paths behind each lane
#
# Lanes: api, cli, web, ios, android, desktop, and compat when the change
# touches a shape that released clients read (the APIs the app and the CLI call,
# the daemon's protocol): their last release then runs against this change too.
# desktop covers web code only the desktop app renders, web changes whose lines
# mention the desktop, and the Electron shell (apps/desktop); --why tells them
# apart.
# Nothing printed means no lane: docs, tests, CI config or skills only. Runs on
# macOS's bash 3.2.
set -euo pipefail

WHY=0
if [ "${1:-}" = --why ]; then WHY=1; shift; fi
HEAD_REF=${2:-HEAD}
BASE_REF=${1:-$(git merge-base origin/main "$HEAD_REF")}
# Read the diff here, not in the loop's process substitution, whose failure set -e
# never sees: a bad ref would print no lanes, which reads as "nothing to verify".
changed_paths=$(git diff --name-only "$BASE_REF" "$HEAD_REF")

lanes_of() { # PATH -> its lanes, one per line, or nothing
  case $1 in
    backend/src/*/tests/* | backend/tests/* | */test_*.py) return 0 ;;
  esac
  case $1 in
    backend/src/backend/api/* | backend/src/servers/api/* | backend/src/servers/mcp/* | \
      backend/src/servers/fastapi_server/* | backend/src/protocol/* | backend/src/vicoa/rpc/*) echo compat ;;
  esac
  case $1 in
    backend/src/vicoa/* | backend/src/integrations/*) echo cli ;;
    backend/src/backend/* | backend/src/servers/* | backend/src/shared/* | backend/src/protocol/*) echo api ;;
    backend/pyproject.toml | backend/uv.lock | backend/requirements*.txt) echo api ;;
    apps/web/content/* | apps/web/*.test.ts | apps/web/*.test.tsx) ;;
    apps/web/*/desktop-* | apps/web/*/use-desktop-* | apps/web/components/desktop/*) echo desktop ;;
    apps/web/*) echo web ;;
    apps/mobile/test/* | apps/mobile/*.md) ;;
    apps/mobile/android/*) echo android ;;
    apps/mobile/*) echo ios ;;
    apps/desktop/*) echo desktop ;;
  esac
}

changed_lines() { # PATH
  git diff -U0 "$BASE_REF" "$HEAD_REF" -- "$1" | grep -E '^[+-]' | grep -vE '^(\+\+\+|---) ' || true
}

# A release bump: the file's changed lines differ only in version numbers
# (pyproject, pubspec, package.json, a version string in code).
version_only() { # PATH
  local changed norm minus plus
  changed=$(changed_lines "$1")
  [ -n "$changed" ] || return 1
  norm='s/[0-9]+\.[0-9]+\.[0-9]+([+.-][0-9A-Za-z.]+)?/V/g'
  minus=$(printf '%s\n' "$changed" | grep '^-' | sed -E "s/^-//; $norm" | sort || true)
  plus=$(printf '%s\n' "$changed" | grep '^+' | sed -E "s/^\+//; $norm" | sort || true)
  [ -n "$minus" ] && [ "$minus" = "$plus" ]
}

pairs="" # "lane path" lines
while IFS= read -r path; do
  [ -n "$path" ] || continue
  lanes=$(lanes_of "$path")
  [ -n "$lanes" ] || continue
  version_only "$path" && continue
  for lane in $lanes; do
    pairs="$pairs$lane $path"$'\n'
    # Dart that branches on Android is Android's lane too.
    case $lane:$path in
      ios:*.dart)
        if changed_lines "$path" | grep -E '(Platform\.isAndroid|TargetPlatform\.android)' >/dev/null; then
          pairs="${pairs}android $path"$'\n'
        fi
        ;;
      web:*)
        if changed_lines "$path" | grep -E '([Dd]esktop|DESKTOP|__VICOA_)' >/dev/null; then
          pairs="${pairs}desktop $path"$'\n'
        fi
        ;;
    esac
  done
done <<<"$changed_paths"

for lane in api cli web ios android desktop compat; do
  paths=$(printf '%s' "$pairs" | awk -v l="$lane" '$1 == l { print $2 }')
  [ -n "$paths" ] || continue
  if [ "$WHY" = 1 ]; then
    echo "$lane: $(echo "$paths" | tr '\n' ' ' | sed 's/ $//')"
  else
    echo "$lane"
  fi
done
