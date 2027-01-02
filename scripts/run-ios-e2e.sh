#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# Boot a synth gateway against the e2e-minimal universe and run the iOS
# live-gateway E2E suites against it: the transport suites, then the app's own
# screens for what only a person tapping can do. Tears the gateway down on exit.
#
# Why this exists: the iOS XCTest target ships unit tests that mock the
# HTTP layer (`SearchClientTests`, `GatewayClientTests`, etc.), which
# catch wire-shape bugs at decode time but miss the class of regression
# where the GATEWAY's actual response shape drifts. This wrapper runs
# `GatewayLiveE2ETests` — the same Swift transport code, against a real
# gateway process — so a renamed field or moved route fails CI
# explicitly.
#
# Usage:
#   scripts/run-ios-e2e.sh                    # prepare an available iPhone
#   OMNESIS_E2E_DEST='platform=iOS Simulator,name=iPhone 17' scripts/run-ios-e2e.sh
#
# Layout:
#   - port 17601 (avoids prod 7600, demo 27600)
#   - config dir /tmp/omnesis-ios-e2e (wiped on each run)
#   - universe e2e-minimal (slim, deterministic, fast boot)
#
# Tests use a genuinely paired owner phone, so native-only owner boundaries
# are exercised as well as the transport response shapes.

set -euo pipefail

export OMNESIS_RUNTIME_MODE=test
export OMNESIS_TELEMETRY=off

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Preserve setup-node's selected binary (and caller tool shims).
if ! command -v node >/dev/null 2>&1; then
  export PATH="/opt/homebrew/opt/node@24/bin:$PATH"
fi
export OMNESIS_CONFIG_DIR="${OMNESIS_CONFIG_DIR:-/tmp/omnesis-ios-e2e}"
export OMNESIS_GATEWAY_PORT="${OMNESIS_GATEWAY_PORT:-17601}"
export OMNESIS_SYNTH_UNIVERSE="${OMNESIS_SYNTH_UNIVERSE:-e2e-minimal}"
# The live transport suite exercises the optional Tasks and Watches APIs.
# Open the Lab explicitly; the synthetic-mode flag never opts into products.
export OMNESIS_EXPERIMENTAL=1
# Keep the gateway off the network, like every gateway the E2E suites spawn.
# Synthetic sources inherit their real providers' hosted icons, and a descriptor
# listing waits for each one, so third-party hosts would decide how long the
# suite's requests take.
export OMNESIS_E2E_DISABLE_ICON_FETCH=1
export OMNESIS_E2E_DISABLE_RELEASE_CHECK=1

# Resolve before starting the gateway: runtime download/boot can take minutes.
# CI may supply a destination it has already prepared on this runner.
if [[ -n "${OMNESIS_E2E_DEST:-}" ]]; then
  DEST="$OMNESIS_E2E_DEST"
else
  UDID="$(node "$ROOT/scripts/ci/prepare-ios-simulator.mjs")"
  DEST="platform=iOS Simulator,id=$UDID"
fi

# Make sure the Xcode project is current (project.yml might have changed
# since the last xcodegen run).
cd "$ROOT/ios"
xcodegen generate >/dev/null
export OMNESIS_IOS_PACKAGES_DIR="${OMNESIS_IOS_PACKAGES_DIR:-$ROOT/ios/build/packages}"
"$ROOT/scripts/ci/resolve-ios-packages.sh" Omnesis
PACKAGE_FLAGS=(-clonedSourcePackagesDirPath "$OMNESIS_IOS_PACKAGES_DIR" -disableAutomaticPackageResolution)

# CoreSimulator boot readiness does not guarantee Xcode has discovered the
# device. Wait for the actual scheme's eligible destination before booting data.
node "$ROOT/scripts/ci/wait-ios-destination.mjs" "$DEST" "${PACKAGE_FLAGS[@]}"

URL="https://localhost:${OMNESIS_GATEWAY_PORT}"

# Wipe previous state so each run is deterministic.
if [[ -d "$OMNESIS_CONFIG_DIR" ]]; then
  "$ROOT/scripts/synth-gateway.sh" stop >/dev/null 2>&1 || true
  rm -rf "$OMNESIS_CONFIG_DIR"
fi

cleanup() {
  if [[ -n "${LOAD_PID:-}" ]]; then kill "$LOAD_PID" 2>/dev/null || true; fi
  echo "→ Stopping synth gateway…"
  "$ROOT/scripts/synth-gateway.sh" stop >/dev/null 2>&1 || true
  "$ROOT/scripts/ci/native-live-fixture.sh" stop
  rm -f /tmp/omnesis-ios-e2e-config.json
}
# Startup can fail after spawning either process; always tear both down.
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

FIXTURE_DIR="$("$ROOT/scripts/ci/native-live-fixture.sh" start)"
# shellcheck disable=SC1091
source "$FIXTURE_DIR/fixture.env"

echo "→ Booting synth gateway on $URL (universe=$OMNESIS_SYNTH_UNIVERSE)…"
# start verifies the token, CA and HTTP 200 readiness, then seeds sources so
# the Swift search clients have real gateway data to decode.
if ! "$ROOT/scripts/synth-gateway.sh" start >/dev/null; then
  tail -50 "$OMNESIS_CONFIG_DIR/logs/gateway.stdout.log" >&2 2>/dev/null || true
  exit 1
fi

TOKEN="$(cat "$OMNESIS_CONFIG_DIR/token")"
if [[ -z "$TOKEN" ]]; then
  echo "No admin token at $OMNESIS_CONFIG_DIR/token" >&2
  exit 1
fi
echo "→ Gateway up. Token captured."

# Opt into only the products this fixture exercises. Keep the Brain off so
# autonomous background work cannot alter the live transport test's inputs.
for feature in tasks watches; do
  curl --fail --silent --show-error --cacert "$OMNESIS_CONFIG_DIR/tls/cert.pem" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -X PUT --data '{"enabled":true}' "${URL}/admin/lab/$feature" >/dev/null
done
# Publish the filter lists before the access-level cases.
for source_id in $(curl -skf -H "Authorization: Bearer $TOKEN" "${URL}/admin/sources" |
  python3 -c "import sys,json; d=json.load(sys.stdin); print('\n'.join(s['id'] for s in d.get('items', d.get('sources', []))))"); do
  curl -sk -o /dev/null -H "Authorization: Bearer $TOKEN" -X POST \
    "${URL}/admin/sources/$(python3 -c 'import sys,urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$source_id")/sync" || true
done

# Poll until Jane Doe resolves in the people graph. `synth-gateway.sh
# seed_sources` returns when /admin/sources/add POSTs land, but
# `resolveDocumentPeople` runs as a background writer-handler — the
# iOS tests assume the graph is stable, so block until it is.
echo "→ Waiting for people graph to settle (looking for Jane Doe)…"
for _ in $(seq 1 60); do
  count=$(curl -sk -H "Authorization: Bearer $TOKEN" \
    "${URL}/people/search?q=Jane%20Doe&limit=1" \
    | python3 -c "import sys,json; d=json.load(sys.stdin); print(len(d.get('items',[])))" 2>/dev/null || echo "0")
  if [[ "$count" -ge 1 ]]; then
    echo "  people graph ready."
    break
  fi
  sleep 1
done
if [[ "$count" -lt 1 ]]; then
  echo "Jane Doe never appeared in /people/search after 60s." >&2
  tail -30 "$OMNESIS_CONFIG_DIR/logs/collector.log" 2>/dev/null || true
  exit 1
fi

# Every one of these runs every test against the gateway.
LIVE_SUITES=(
  GatewayLiveE2ETests
  GatewayLiveE2EPoliciesTests
  GatewayLiveE2EWatchesTests
  GatewayLiveE2EAccessTests
  GatewayLiveE2ESettingsTests
  GatewayLiveE2EShareTests
  GatewayLiveE2EFindingTests
  GatewayLiveE2EPhotosTests
  GatewayLiveE2EPicturesTests
  GatewayLiveE2EAddSourceTests
  GatewayLiveE2ESourceAdminTests
)
# The photo suite reads the simulator's own library, and nobody is there to
# answer the permission prompt. `simctl` records the grant in the form that
# predates limited access, for which iOS still prompts; version 2 is the one
# an owner's "Allow Full Access" leaves.
SIMULATOR="$(sed -nE 's/.*(^|,)(id|name)=([^,]+).*/\3/p' <<<"$DEST")"
xcrun simctl bootstatus "$SIMULATOR" -b >/dev/null
# The live suites run under an identity of their own, so a share never reaches an installed app.
BUNDLE_ID=dev.omnesis.sharefixture
xcrun simctl privacy "$SIMULATOR" grant photos "$BUNDLE_ID"
sqlite3 "$(xcrun simctl getenv "$SIMULATOR" HOME)/Library/TCC/TCC.db" \
  "UPDATE access SET auth_version = 2 WHERE service = 'kTCCServicePhotos' AND client = '$BUNDLE_ID'"
# The same gateway, driven through the app's screens. Screenshots stay in
# /tmp/omnesis-snapshots.
LIVE_UI_SUITE=UITests/OmnesisLiveUITests/SignInOnThisPhoneUITests.swift
echo "→ Running the live suites against the gateway…"
# Hand the URL + token to the simulator's test process via a file at a
# host-readable path. xcodebuild doesn't propagate env vars into the
# simulator-side test runner, but the simulator inherits the macOS user's
# filesystem access and CAN read `/tmp/*` paths. The test class
# (GatewayLiveE2ETests.setUp, GatewayLiveE2ECase.setUp) reads this file and throws
# XCTSkip if it's missing — so running xcodebuild test directly without
# this wrapper script skips the suite cleanly.
CONFIG_FILE=/tmp/omnesis-ios-e2e-config.json
# The app pins the gateway's certificate, as it does after a scanned code.
TLS_FINGERPRINT="$(openssl x509 -in "$OMNESIS_CONFIG_DIR/tls/cert.pem" -noout -fingerprint -sha256 |
  cut -d= -f2 | tr -d ':' | tr '[:upper:]' '[:lower:]')"
# Pair a real owner phone; the helper writes its short-lived config owner-only.
node "$ROOT/scripts/ci/native-e2e-pair.mjs" "$URL" "$OMNESIS_CONFIG_DIR/token" "$OMNESIS_CONFIG_DIR/tls/cert.pem" ios "$CONFIG_FILE" "$TLS_FINGERPRINT"
"$ROOT/scripts/ci/native-live-fixture.sh" seed "$URL" "$CONFIG_FILE"
RESULT_DIR="$(mktemp -d)"
trap 'cleanup; rm -f "$CONFIG_FILE"; rm -rf "$RESULT_DIR"' EXIT

# Every xcodebuild process discovers simulators afresh. On a loaded hosted
# runner that discovery can give up with no simulators at all, even though the
# readiness wait above saw the phone; xcodebuild then refuses the destination
# (exit 70) before it builds or runs anything. Wait for the destination again
# and retry that refusal once. Any other failure, or a second refusal, fails.
LOST_DESTINATION="Unable to find a device matching the provided destination specifier"
for attempt in 1 2; do
  # A refused run may already have written its result bundle, and xcodebuild
  # will not overwrite one.
  rm -rf "$RESULT_DIR/live.xcresult"
  status=0
  xcodebuild test \
    -project Omnesis.xcodeproj \
    -scheme Omnesis OMNESIS_BUNDLE_ID="$BUNDLE_ID" \
    OMNESIS_APP_DISPLAY_NAME=NotesQA OMNESIS_SHARE_DISPLAY_NAME=NotesQA -parallel-testing-enabled NO \
    -destination "$DEST" \
    "${PACKAGE_FLAGS[@]}" \
    -resultBundlePath "$RESULT_DIR/live.xcresult" \
    "${LIVE_SUITES[@]/#/-only-testing:OmnesisTests/}" \
    -only-testing:OmnesisTests/RealtimeAudioCaptureDeviceTests \
    2>&1 | tee "$RESULT_DIR/xcodebuild.log" || status=$?
  if [[ "$status" -eq 70 && "$attempt" -eq 1 ]] &&
    grep -qF "$LOST_DESTINATION" "$RESULT_DIR/xcodebuild.log"; then
    echo "→ Xcode lost $DEST before building; waiting for it again and retrying once…" >&2
    node "$ROOT/scripts/ci/wait-ios-destination.mjs" "$DEST" "${PACKAGE_FLAGS[@]}"
    continue
  fi
  if [[ "$status" -ne 0 ]]; then exit "$status"; fi
  break
done

# Gateway coverage must never silently skip. Hardware probes must pass when
# their explicit local fixture is enabled, and otherwise remain skipped.
LIVE_SOURCES=("${LIVE_SUITES[@]/#/Tests/OmnesisTests/}")
xcrun xcresulttool get test-results tests --path "$RESULT_DIR/live.xcresult" \
  >"$RESULT_DIR/tests.json"
node "$ROOT/scripts/ci/verify-ios-e2e-results.mjs" \
  "$RESULT_DIR/tests.json" \
  --capture Tests/OmnesisTests/RealtimeAudioCaptureDeviceTests.swift \
  /tmp/omnesis-ios-audio-capture-test.json \
  "${LIVE_SOURCES[@]/%/.swift}"

# Keep the real paired app, storage, and gateway. The sender needs neither
# collector sync nor the watch evaluations left by the transport suites.
"$ROOT/scripts/synth-gateway.sh" stop-collector
curl --fail --silent --show-error --max-time 60 --cacert "$OMNESIS_CONFIG_DIR/tls/cert.pem" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -X PUT --data '{"enabled":false}' "${URL}/admin/lab/watches" >/dev/null

# Compiling the second app can evict the fixture on small simulator hosts.
# Check the exact read path after the build, before timing any UI actions.
SENDER=(-project Omnesis.xcodeproj -scheme ShareSender -destination "$DEST"
  -parallel-testing-enabled NO "${PACKAGE_FLAGS[@]}")
xcodebuild build-for-testing "${SENDER[@]}"
curl --fail --silent --show-error --max-time 60 --cacert "$OMNESIS_CONFIG_DIR/tls/cert.pem" \
  -H "Authorization: Bearer $TOKEN" "${URL}/notes/history" >/dev/null
# How busy the machine is while the share journey and the screens are driven,
# to tell a system process that got no time from one that got stuck (#2389).
# `cleanup` stops it. The sampler turns off errexit: `head` closing the pipe
# fails `ps` under pipefail, which would end the loop after its first sample.
(
  set +e
  while sleep 10; do
    date -u +%FT%TZ
    uptime
    ps -Aro %cpu,command | cut -c1-110 | head -12
  done
) >"$OMNESIS_CONFIG_DIR/logs/host-load.log" 2>&1 &
LOAD_PID=$!
share_status=0
# The wrapper starts the run again once when the UI test runner never loaded.
node "$ROOT/scripts/ci/xcodebuild-ui-tests.mjs" --log "$RESULT_DIR/xcodebuild-share.log" -- \
  test-without-building "${SENDER[@]}" \
  -resultBundlePath "$RESULT_DIR/share.xcresult" \
  -only-testing:ShareJourneyTests/ShareJourneyTests || share_status=$?
# The share extension logs each save step to the simulator's log, which
# xcodebuild does not show. Print them, and keep them with the failure logs, so
# a slow save says whether preparing, sending or closing took the time (#2355).
SIMULATOR=booted
if [[ "$DEST" =~ id=([0-9A-Fa-f-]+) ]]; then SIMULATOR="${BASH_REMATCH[1]}"; fi
xcrun simctl spawn "$SIMULATOR" log show --style compact --last 30m \
  --predicate 'subsystem == "dev.omnesis.ios" AND category == "share"' 2>&1 |
  tee "$OMNESIS_CONFIG_DIR/logs/share-extension.log" || true
if [[ "$share_status" -ne 0 ]]; then
  # A save has sat with its upload unsent for minutes, then reached the gateway
  # the moment the test runner opened a connection of its own (#2355). Both
  # evaluate the gateway's certificate through trustd, so keep what trustd and
  # the two processes' network and trust stacks logged.
  xcrun simctl spawn "$SIMULATOR" log show --style compact --info --last 30m \
    --predicate 'process IN {"trustd", "securityd"} OR (process IN {"OmnesisShareExtension", "ShareJourneyTests-Runner"} AND subsystem IN {"com.apple.network", "com.apple.CFNetwork", "com.apple.securityd", "com.apple.security"})' \
    >"$OMNESIS_CONFIG_DIR/logs/share-system.log" 2>&1 || true
  exit "$share_status"
fi
xcrun xcresulttool get test-results tests --path "$RESULT_DIR/share.xcresult" \
  >"$RESULT_DIR/share.json"
node "$ROOT/scripts/ci/verify-ios-e2e-results.mjs" "$RESULT_DIR/share.json" UITests/ShareJourneyTests/ShareJourneyTests.swift

echo "→ Running the app's screens against the gateway…"
ui_status=0
node "$ROOT/scripts/ci/xcodebuild-ui-tests.mjs" --log "$RESULT_DIR/xcodebuild-ui.log" -- test \
  -project Omnesis.xcodeproj \
  -scheme OmnesisLiveUITests \
  -destination "$DEST" \
  "${PACKAGE_FLAGS[@]}" \
  -resultBundlePath "$RESULT_DIR/live-ui.xcresult" || ui_status=$?
# What the app logged of each sign-in: its page, the code that came back and
# the gateway's answer, without codes or addresses (#2389).
xcrun simctl spawn "$SIMULATOR" log show --style compact --last 30m \
  --predicate 'subsystem == "dev.omnesis.ios" AND category BEGINSWITH "signin"' 2>&1 |
  tee "$OMNESIS_CONFIG_DIR/logs/sign-in.log" || true
kill "$LOAD_PID" 2>/dev/null || true
if [[ "$ui_status" -ne 0 ]]; then
  # What the system's browser did with the pages it was given: most of a failed
  # sign-in happens in Apple's processes, which the app's own log does not show.
  xcrun simctl spawn "$SIMULATOR" log show --style compact --last 40m \
    --predicate 'process IN {"SafariViewService", "com.apple.WebKit.Networking", "trustd", "AuthenticationServicesAgent"} OR (process == "Omnesis" AND subsystem IN {"com.apple.network", "com.apple.CFNetwork", "com.apple.AuthenticationServices"})' \
    >"$OMNESIS_CONFIG_DIR/logs/system-browser.log" 2>&1 || true
  exit "$ui_status"
fi
xcrun xcresulttool get test-results tests --path "$RESULT_DIR/live-ui.xcresult" \
  >"$RESULT_DIR/ui-tests.json"
node "$ROOT/scripts/ci/verify-ios-e2e-results.mjs" "$RESULT_DIR/ui-tests.json" "$LIVE_UI_SUITE"
echo "✓ iOS live-gateway E2E complete."
