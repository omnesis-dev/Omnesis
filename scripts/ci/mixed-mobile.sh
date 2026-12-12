#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# Manual hosted diagnostic. Neither product checkout is patched to run it.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
[[ "$CANDIDATE" =~ ^[0-9a-f]{40}$ ]]
git rev-list --first-parent origin/main | grep -Fx "$CANDIDATE"
prepare_ios() {
  cd "$phone/ios"
  echo 'DEVELOPMENT_TEAM = ' > Local.xcconfig
  udid="$(node "$root/scripts/ci/prepare-ios-simulator.mjs")"
  echo "OMNESIS_JOURNEY_IOS_UDID=$udid" >> "$GITHUB_ENV"
  dest="platform=iOS Simulator,id=$udid"
  xcodegen generate
  export OMNESIS_IOS_PACKAGES_DIR="$scratch/packages"
  "$phone/scripts/ci/resolve-ios-packages.sh" Omnesis
  flags=(-clonedSourcePackagesDirPath "$OMNESIS_IOS_PACKAGES_DIR" -disableAutomaticPackageResolution)
  node "$root/scripts/ci/wait-ios-destination.mjs" "$dest" "${flags[@]}"
}

if [[ "$RELEASE" == batch ]]; then
  [[ "$PLATFORM" == ios && "$DIRECTION" == older-gateway ]]
  case "$COHORT" in
    remaining) releases=(v0.7.8 v0.8.0 v0.8.1) ;;
    all) releases=(v0.7.0 v0.7.8 v0.8.0 v0.8.1) ;;
    *) exit 2 ;;
  esac
  root="$PWD"
  scratch="$(mktemp -d "${RUNNER_TEMP:?}/ios-batch.XXXXXXXX")"
  phone="$scratch/phone"
  git worktree add --detach "$phone" "$CANDIDATE"
  prepare_ios
  xcodebuild build-for-testing -project Omnesis.xcodeproj -scheme Omnesis -destination "$dest" \
    "${flags[@]}" -derivedDataPath "$scratch/derived"
  products="$scratch/derived/Build/Products"
  find "$products" -type f \( -path '*/OmnesisTests.xctest/OmnesisTests' -o -path '*/Omnesis.app/Omnesis' -o -path '*/Omnesis.app/Omnesis.debug.dylib' \) \
    -exec shasum -a 256 {} + > "$scratch/identity"
  grep -F 'OmnesisTests.xctest/OmnesisTests' "$scratch/identity"
  grep -F 'Omnesis.app/Omnesis' "$scratch/identity"
  cd "$root"
  failed=0
  for release in "${releases[@]}"; do
    echo "::group::Current iOS against $release"
    # Reset both the app container and simulator keychain between pairings.
    xcrun simctl shutdown "$udid"
    xcrun simctl erase "$udid"
    xcrun simctl boot "$udid"
    xcrun simctl bootstatus "$udid" -b
    if ! RELEASE="$release" IOS_BATCH="$scratch" IOS_UDID="$udid" bash scripts/ci/mixed-mobile.sh; then
      echo "::error::Current iOS against $release failed"
      failed=1
    fi
    echo "::endgroup::"
  done
  shasum -a 256 -c "$scratch/identity"
  exit "$failed"
fi

case "$RELEASE" in
  v0.7.0) old=e5d983f12eaa9b7fb8158c23b413207f458140b2 ;;
  v0.7.8) old=262725707e839cf270c4c754e90a2fca14093e8c ;;
  v0.8.0) old=7a27fdedb9b7685e059cabb2240a9ff9f7eada62 ;;
  v0.8.1) old=2ae3aa097c6ab49dc8dedc65a514c7f8e2062913 ;;
  *) exit 2 ;;
esac
[[ "$(git rev-parse "refs/tags/$RELEASE^{commit}")" == "$old" && "$old" != "$CANDIDATE" ]]
case "$DIRECTION" in
  older-phone) phone_sha="$old"; gateway_sha="$CANDIDATE" ;;
  older-gateway) phone_sha="$CANDIDATE"; gateway_sha="$old" ;;
  *) exit 2 ;;
esac
echo "$PLATFORM $phone_sha → gateway $gateway_sha"
root="$PWD"
scratch="$(mktemp -d "${RUNNER_TEMP:?}/mixed.XXXXXXXX")"
phone="$scratch/phone"
gateway="$scratch/gateway"
if [[ -n "${IOS_BATCH:-}" ]]; then
  [[ "$PLATFORM" == ios && "$DIRECTION" == older-gateway ]]
  phone="$IOS_BATCH/phone"
  [[ "$(git -C "$phone" rev-parse HEAD)" == "$phone_sha" ]]
else
  git worktree add --detach "$phone" "$phone_sha"
fi
git worktree add --detach "$gateway" "$gateway_sha"
(cd "$gateway" && scripts/ci/npm-ci.sh)

# Select the historical suite by name. A removed or skipped test must fail.
if [[ "$PLATFORM" == ios ]]; then
  source_file=ios/Tests/OmnesisTests/GatewayLiveE2ETests.swift
  if [[ -n "${IOS_BATCH:-}" ]]; then
    cd "$phone/ios"
    dest="platform=iOS Simulator,id=${IOS_UDID:?}"
    flags=(-clonedSourcePackagesDirPath "$IOS_BATCH/packages" -disableAutomaticPackageResolution -derivedDataPath "$IOS_BATCH/derived")
    action=test-without-building
    shasum -a 256 -c "$IOS_BATCH/identity"
  else
    prepare_ios
    action=test
  fi
elif [[ "$PLATFORM" == android ]]; then
  class=dev.omnesis.android.transport.e2e.GatewayLiveE2ETest
  source_file="android/core-transport/src/test/kotlin/${class//.//}.kt"
  cd "$phone/android"
  source scripts/android-env.sh
  "$root/scripts/ci/gradlew.sh" :core-transport:compileDebugUnitTestKotlin -PomnesisE2e
else
  exit 2
fi
git -C "$root" show "$old:$source_file" > "$scratch/historical"
python3 "$root/scripts/ci/mixed-mobile.py" "$scratch/historical" "$phone/$source_file" > "$scratch/names"
cat "$scratch/names"

export OMNESIS_CONFIG_DIR="$scratch/state" OMNESIS_GATEWAY_PORT=18643 OMNESIS_SYNTH_UNIVERSE=e2e-minimal
export OMNESIS_E2E_DISABLE_ICON_FETCH=1 OMNESIS_E2E_DISABLE_RELEASE_CHECK=1
unset OMNESIS_CLOUD_RELAY_URL OMNESIS_EXPERIMENTAL
if [[ ( "$PLATFORM" == ios || "$RELEASE" != v0.7.0 ) && ( "$DIRECTION" == older-phone || "$RELEASE" == v0.8.* ) ]]; then
  export OMNESIS_EXPERIMENTAL=1
fi
config="/tmp/omnesis-$PLATFORM-e2e-config.json"
[[ ! -e "$config" && ! -L "$config" ]]
synth="$gateway/scripts/synth-gateway.sh"
cleanup() {
  rm -f "$config"
  "$synth" stop >/dev/null
  if [[ -n "${IOS_BATCH:-}" ]]; then
    # Only the disposable gateway checkout. Each release gets its own state.
    git -C "$root" worktree remove --force "$gateway"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
"$synth" start >"$scratch/synth.log" 2>&1 || { echo 'Synthetic startup failed'; exit 1; }
url="https://localhost:$OMNESIS_GATEWAY_PORT"
cert="$OMNESIS_CONFIG_DIR/tls/cert.pem"
token="$OMNESIS_CONFIG_DIR/token"
request() {
  curl --silent --show-error --fail --max-time 20 --cacert "$cert" -H "Authorization: Bearer $(cat "$token")" "$@"
}
if [[ "${OMNESIS_EXPERIMENTAL:-}" == 1 ]]; then
  # v0.7.0 exercises privacy approvals but has no Tasks journey.
  if [[ "$RELEASE" != v0.7.0 ]]; then
    request -X PUT -H 'Content-Type: application/json' --data '{"enabled":true}' "$url/admin/lab/tasks" >/dev/null
  fi
  if [[ "$PLATFORM" == ios ]]; then
    request -X PUT -H 'Content-Type: application/json' --data '{"enabled":true}' "$url/admin/lab/watches" >/dev/null
  fi
fi
# Require nonempty synthetic data, a resolved person, and a ready collector.
ready=0
for _ in {1..90}; do
  if request "$url/people/search?q=Jane%20Doe&limit=1" | python3 -c 'import json,sys; sys.exit(not json.load(sys.stdin)["items"])' &&
     request "$url/status" | python3 -c 'import json,sys; sys.exit(json.load(sys.stdin)["documents"]["total"] < 1)' &&
     request "$url/admin/source-descriptors" >/dev/null; then ready=1; break; fi
  sleep 1
done
[[ "$ready" == 1 ]] || { echo 'Synthetic readiness failed'; exit 1; }
fingerprint="$(openssl x509 -fingerprint -sha256 -noout -in "$cert" | cut -d= -f2 | tr -d ':')"
[[ "$fingerprint" =~ ^[A-Fa-f0-9]{64}$ ]]
node "$root/scripts/ci/native-e2e-pair.mjs" "$url" "$token" "$cert" "$PLATFORM" "$config" "$fingerprint"

if [[ "$PLATFORM" == ios ]]; then
  while read -r name; do flags+=("-only-testing:OmnesisTests/GatewayLiveE2ETests/$name"); done < "$scratch/names"
  xcodebuild "$action" -project Omnesis.xcodeproj -scheme Omnesis -destination "$dest" \
    "${flags[@]}" -resultBundlePath "$scratch/live.xcresult"
  xcrun xcresulttool get test-results tests --path "$scratch/live.xcresult" > "$scratch/results.json"
  node --input-type=module - "$root" "$scratch" <<'JS'
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const [root, scratch] = process.argv.slice(2);
const { verifyIOSE2EResults } = await import(pathToFileURL(root + "/scripts/ci/verify-ios-e2e-results.mjs"));
const names = readFileSync(scratch + "/names", "utf8").trim().split("\n");
const report = JSON.parse(readFileSync(scratch + "/results.json", "utf8"));
console.log(verifyIOSE2EResults(report, {GatewayLiveE2ETests: {names, result: "Passed"}}));
JS
else
  flags=()
  while read -r name; do flags+=(--tests "$class.$name"); done < "$scratch/names"
  "$root/scripts/ci/gradlew.sh" -PomnesisE2e :core-transport:testDebugUnitTest --rerun "${flags[@]}"
  xml="core-transport/build/test-results/testDebugUnitTest/TEST-$class.xml"
  python3 "$root/scripts/ci/mixed-mobile.py" "$scratch/historical" "$phone/$source_file" "$xml"
fi
git -C "$phone" diff --exit-code HEAD -- ios/Sources ios/Tests android
git -C "$gateway" diff --exit-code HEAD -- packages package-lock.json
echo "Verified $PLATFORM $phone_sha → gateway $gateway_sha"
