#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# Signs in to a source from the real app in the real Chrome of an emulator
# (:sign-in-tests), against the gateway scripts/run-android-e2e.sh has running.
#
#   android-sign-in-e2e.sh available
#     Whether this machine has an emulator running, or one it can start.
#   android-sign-in-e2e.sh build
#   android-sign-in-e2e.sh run <gateway url> <token> <fingerprint> <native config>
#
# It uses the emulator that is running, or starts OMNESIS_ANDROID_E2E_AVD (default:
# the first phone the machine has), read-only and without a window, and stops it.
# Screenshots land in OMNESIS_ANDROID_E2E_SHOTS (default: /tmp/omnesis-android-sign-in).
# OMNESIS_ANDROID_E2E_ONLY=<method>[,<method>…] runs those tests alone.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck disable=SC1091
source "$ROOT/android/scripts/android-env.sh"
SHOTS="${OMNESIS_ANDROID_E2E_SHOTS:-/tmp/omnesis-android-sign-in}"
DEVICE_SHOTS=/data/local/tmp/omnesis-sign-in
TESTS=dev.omnesis.android.signin
CLASS=$TESTS.SignInReturnTest
# Away from the ports a person's own emulators take first.
PORT=5580

running_emulator() {
  command -v adb >/dev/null || return 0
  adb devices | awk '$1 ~ /^emulator-/ && $2 == "device" { print $1; exit }'
}

phone_avd() {
  if [[ -n "${OMNESIS_ANDROID_E2E_AVD:-}" ]]; then
    echo "$OMNESIS_ANDROID_E2E_AVD"
    return
  fi
  command -v emulator >/dev/null || return 0
  local avd
  for avd in $(emulator -list-avds 2>/dev/null | grep -E '^[A-Za-z0-9._-]+$'); do
    if ! grep -qE '^tag.id *= *(android-wear|android-tv|google-tv|android-automotive)' \
      "${ANDROID_AVD_HOME:-$HOME/.android/avd}/$avd.avd/config.ini" 2>/dev/null; then
      echo "$avd"
      return
    fi
  done
}

emulator_pid=""
stop_emulator() {
  [[ -n "$emulator_pid" ]] || return 0
  adb emu kill >/dev/null 2>&1 || true
  for _ in $(seq 1 20); do
    kill -0 "$emulator_pid" 2>/dev/null || return 0
    sleep 1
  done
  kill -9 "$emulator_pid" 2>/dev/null || true
}

wait_for_boot() {
  local _
  for _ in $(seq 1 150); do
    [[ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" == 1 ]] && return 0
    if [[ -n "$emulator_pid" ]] && ! kill -0 "$emulator_pid" 2>/dev/null; then break; fi
    sleep 2
  done
  echo "The emulator never finished booting." >&2
  tail -40 "$SHOTS/emulator.log" >&2 2>/dev/null || true
  return 1
}

run() {
  local url="$1" token="$2" fingerprint="$3" config="$4"
  local gateway_port="${url##*:}" page_port api output only method
  page_port="$(python3 -c 'import json, sys, urllib.parse; print(urllib.parse.urlparse(json.load(open(sys.argv[1]))["fixture"]["signInPage"]).port)' "$config")"
  rm -rf "$SHOTS"
  mkdir -p "$SHOTS"

  ANDROID_SERIAL="$(running_emulator)"
  export ANDROID_SERIAL
  if [[ -z "$ANDROID_SERIAL" ]]; then
    export ANDROID_SERIAL="emulator-$PORT"
    trap stop_emulator EXIT
    trap 'exit 1' INT TERM
    echo "→ Starting the emulator $(phone_avd)…"
    nohup emulator -avd "$(phone_avd)" -port "$PORT" -read-only -no-window -no-snapshot \
      -no-audio -no-boot-anim -memory 3072 >"$SHOTS/emulator.log" 2>&1 </dev/null &
    emulator_pid=$!
  fi
  wait_for_boot
  api="$(adb shell getprop ro.build.version.sdk | tr -d '\r')"
  if ! adb shell pm path com.android.chrome >/dev/null; then
    echo "The emulator has no Chrome; use a Google APIs image." >&2
    return 1
  fi
  echo "→ API $api, $(adb shell dumpsys package com.android.chrome | grep -m1 versionName | tr -d ' \r')"

  local scale
  for scale in window_animation_scale transition_animation_scale animator_duration_scale; do
    adb shell settings put global "$scale" 0
  done
  adb shell settings put global hide_error_dialogs 1
  # A phone's keyboard comes up over the app; an emulator with a hardware one hides it.
  adb shell settings put secure show_ime_with_hard_keyboard 1
  adb shell input keyevent KEYCODE_WAKEUP
  adb shell wm dismiss-keyguard || true
  # Chrome reads its command line only while it is the app being debugged. By itself it describes
  # a page to other apps, such as these tests, only some of the time.
  adb shell "echo 'chrome --disable-fre --no-first-run --no-default-browser-check --force-renderer-accessibility --disable-features=AutoDisableAccessibility' > /data/local/tmp/chrome-command-line"
  adb shell am set-debug-app --persistent com.android.chrome
  adb shell am force-stop com.android.chrome
  # The sign-in page is served on the host's loopback, where a browser takes plain http.
  adb reverse "tcp:$page_port" "tcp:$page_port"

  local apk
  for apk in app/build/outputs/apk/play/debug/app-play-debug.apk sign-in-tests/build/outputs/apk/debug/sign-in-tests-debug.apk; do
    adb install -r -t "$ROOT/android/$apk" >/dev/null
  done

  only=$CLASS
  if [[ -n "${OMNESIS_ANDROID_E2E_ONLY:-}" ]]; then
    only=""
    for method in ${OMNESIS_ANDROID_E2E_ONLY//,/ }; do only="${only:+$only,}$CLASS#$method"; done
  fi
  adb logcat -c || true
  adb shell rm -rf "$DEVICE_SHOTS"
  echo "→ Signing in on the emulator…"
  output="$SHOTS/instrumentation.txt"
  # Setting an activity-manager option has no command; the test calls it.
  adb shell am instrument -w -r --no-hidden-api-checks \
    -e class "$only" -e timeout_msec 420000 \
    -e journeyGatewayUrl "https://10.0.2.2:$gateway_port" -e journeyToken "$token" -e journeyFingerprint "$fingerprint" \
    "$TESTS/androidx.test.runner.AndroidJUnitRunner" >"$output" 2>&1 || true
  adb pull "$DEVICE_SHOTS/." "$SHOTS" >/dev/null 2>&1 || true
  adb logcat -d -v time >"$SHOTS/logcat.txt" 2>/dev/null || true
  adb shell am clear-debug-app || true
  adb reverse --remove "tcp:$page_port" || true

  # Every test the class declares has to have run: one that did not is not a pass.
  python3 - "$output" "$ROOT/android/sign-in-tests/src/main/kotlin/${CLASS//.//}.kt" "${OMNESIS_ANDROID_E2E_ONLY:-}" <<'PY'
import re, sys
output, source, only = open(sys.argv[1]).read(), open(sys.argv[2]).read(), sys.argv[3]
expected = len(only.split(",")) if only else len(re.findall(r"^\s*@Test\b", source, re.M))
name, stack, passed, failed = "", "", 0, 0
for line in output.splitlines():
    if match := re.match(r"INSTRUMENTATION_STATUS: test=(.*)", line):
        name = match[1]
    elif match := re.match(r"INSTRUMENTATION_STATUS: stack=(.*)", line):
        stack = match[1]
    elif match := re.match(r"INSTRUMENTATION_STATUS_CODE: (-?\d+)", line):
        if match[1] == "1":
            stack = ""
        elif match[1] == "0":
            passed += 1
            print(f"  ✓ {name}")
        else:
            failed += 1
            print(f"  ✗ {name}: {stack[:1500]}")
print(f"SignInReturnTest: {passed} passed, {failed} failed; {expected} expected")
if failed or passed != expected or expected == 0:
    print(output[-3000:] if not failed else "")
    sys.exit("✗ The sign-in tests did not all pass on the emulator.")
PY
}

case "${1:-}" in
  available) [[ -n "$(running_emulator)" || -n "$(phone_avd)" ]] ;;
  build) cd "$ROOT/android" && "$ROOT/scripts/ci/gradlew.sh" :app:assemblePlayDebug :sign-in-tests:assembleDebug ;;
  run)
    shift
    run "$@"
    ;;
  *)
    echo "usage: android-sign-in-e2e.sh available | build | run <gateway url> <token> <fingerprint> <native config>" >&2
    exit 2
    ;;
esac
