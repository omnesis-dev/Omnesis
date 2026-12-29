#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# Boot a synthetic Omnesis gateway and run the Android live-gateway E2E on the host
# JVM. Mirrors scripts/run-ios-e2e.sh. The gateway serves HTTPS with a self-signed
# cert, so this exercises the real LeafCertPinner (pinned to the leaf fingerprint).
#
# The host JVM cannot show a browser, so signing in to a source is also done in the
# app and Chrome on an emulator (scripts/ci/android-sign-in-e2e.sh).
# OMNESIS_ANDROID_E2E_EMULATOR says whether:
#   auto (default)  when this machine has an emulator, and says so when it does not
#   only            that alone, failing without an emulator
#   off             never
set -euo pipefail

export OMNESIS_RUNTIME_MODE=test
export OMNESIS_TELEMETRY=off

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

export PATH="/opt/homebrew/opt/node@24/bin:$PATH"
export OMNESIS_CONFIG_DIR="${OMNESIS_CONFIG_DIR:-/tmp/omnesis-android-e2e}"
# Outside 17001-17999: the Kotlin compile daemon the build below leaves running
# listens on a random loopback port in that range, and a gateway that cannot
# bind its port exits at once.
export OMNESIS_GATEWAY_PORT="${OMNESIS_GATEWAY_PORT:-16700}"
export OMNESIS_SYNTH_UNIVERSE="${OMNESIS_SYNTH_UNIVERSE:-e2e-minimal}"
# The task transport case opts into its Lab feature.
export OMNESIS_EXPERIMENTAL=1

URL="https://localhost:${OMNESIS_GATEWAY_PORT}"
# No relay is named, and a test gateway (synth-gateway.sh marks it with
# OMNESIS_TEST_INSTANCE=1) never falls back to the production relay, so it has
# no relay at all and nothing leaves the machine.
unset OMNESIS_CLOUD_RELAY_URL
CONFIG_FILE="/tmp/omnesis-android-e2e-config.json"
# Gradle runs through the CI wrapper, which resolves offline when the workflow
# restored the exact Gradle cache entry (OMNESIS_GRADLE_OFFLINE), and stops a
# build that prints nothing for too long with every Gradle thread's stack.
GRADLEW="$ROOT/scripts/ci/gradlew.sh"

EMULATOR="${OMNESIS_ANDROID_E2E_EMULATOR:-auto}"
case "$EMULATOR" in auto | only | off) ;; *) echo "OMNESIS_ANDROID_E2E_EMULATOR must be auto, only or off." >&2; exit 2 ;; esac
if [[ "$EMULATOR" != off ]] && ! "$ROOT/scripts/ci/android-sign-in-e2e.sh" available; then
  if [[ "$EMULATOR" == only ]]; then echo "This machine has no Android emulator." >&2; exit 1; fi
  echo "⚠ No Android emulator here: signing in through a browser will NOT be tested."
  EMULATOR=off
fi

# Compile the test classes before the gateway boots, so the build does not
# compete with the gateway's first indexing pass for a small machine's CPU.
[[ "$EMULATOR" == off ]] || "$ROOT/scripts/ci/android-sign-in-e2e.sh" build
[[ "$EMULATOR" == only ]] || (
  cd "$ROOT/android"
  # shellcheck disable=SC1091
  source scripts/android-env.sh
  "$GRADLEW" :core-transport:compileDebugUnitTestKotlin :core-pairing:compileDebugUnitTestKotlin -PomnesisE2e
)

# Wipe previous state so each run is deterministic.
if [[ -d "$OMNESIS_CONFIG_DIR" ]]; then
  "$ROOT/scripts/synth-gateway.sh" stop >/dev/null 2>&1 || true
  rm -rf "$OMNESIS_CONFIG_DIR"
fi

cleanup() {
  echo "→ Stopping synth gateway…"
  "$ROOT/scripts/synth-gateway.sh" stop >/dev/null 2>&1 || true
  "$ROOT/scripts/ci/native-live-fixture.sh" stop
  rm -f "$CONFIG_FILE"
}
trap cleanup EXIT INT TERM

FIXTURE_DIR="$("$ROOT/scripts/ci/native-live-fixture.sh" start)"
# shellcheck disable=SC1091
source "$FIXTURE_DIR/fixture.env"

echo "→ Booting synth gateway on $URL (universe=$OMNESIS_SYNTH_UNIVERSE)…"
"$ROOT/scripts/synth-gateway.sh" start >/dev/null

# Wait for /health.
for _ in $(seq 1 40); do
  curl -sk "${URL}/health" >/dev/null 2>&1 && break
  sleep 1
done
if ! curl -sk "${URL}/health" >/dev/null 2>&1; then
  echo "Gateway did not come up at $URL after 40s" >&2
  tail -60 "$OMNESIS_CONFIG_DIR/logs/gateway.stdout.log" 2>/dev/null || true
  exit 1
fi

TOKEN="$(cat "$OMNESIS_CONFIG_DIR/token")"

# Publish the filter lists before the access-level cases.
for source_id in $(curl -skf -H "Authorization: Bearer $TOKEN" "${URL}/admin/sources" |
  python3 -c "import sys,json; d=json.load(sys.stdin); print('\n'.join(s['id'] for s in d.get('items', d.get('sources', []))))"); do
  curl -sk -o /dev/null -H "Authorization: Bearer $TOKEN" -X POST \
    "${URL}/admin/sources/$(python3 -c 'import sys,urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$source_id")/sync" || true
done
FINGERPRINT="$(openssl x509 -fingerprint -sha256 -noout -in "$OMNESIS_CONFIG_DIR/tls/cert.pem" | cut -d= -f2 | tr -d ':')"

# Wait for at least one document to be ingested so search has something to return.
echo "→ Waiting for the universe to ingest…"
# See #1814 — refuse an empty corpus before pairing or running product assertions.
ingestion_ready=0
for _ in $(seq 1 90); do
  total=$(curl -sk -H "Authorization: Bearer $TOKEN" "${URL}/status" \
    | python3 -c "import sys,json; print(json.load(sys.stdin).get('documents',{}).get('total',0))" 2>/dev/null || echo 0)
  [[ "${total:-0}" -ge 1 ]] && { ingestion_ready=1; echo "  ingested ${total} documents."; break; }
  sleep 1
done
if [[ "$ingestion_ready" != 1 ]]; then
  echo "No documents were ingested before the readiness deadline; refusing to pair or run Android suites." >&2
  # Keep only capacity facts, excluding retention rules, source IDs and paths.
  curl -skf -m 5 --max-filesize 65536 -H "Authorization: Bearer $TOKEN" "${URL}/admin/storage" |
    python3 -c '
import json, math, sys
try:
    raw = sys.stdin.buffer.read(65537)
    if len(raw) > 65536:
        raise ValueError("oversized response")
    pressure = json.loads(raw)["pressure"]
    number = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
    numeric = lambda d, keys: {k: d[k] for k in keys if k in d and number(d[k])}
    result = numeric(pressure, ["measuredAt", "usageBytes", "validUntil"])
    state = pressure.get("state")
    result["state"] = state if state in ("normal", "warning", "blocked", "unknown") else "unknown"
    result["reasons"] = [r for r in pressure.get("reasons", [])[:4] if r in ("quota", "disk-used", "disk-reserve", "measurement")]
    result["policy"] = numeric(pressure.get("policy", {}), ["maxBytes", "maxDiskUsedPercent", "resumeMarginPercent", "measurementMaxAgeMs", "measurementIntervalMs", "minFreeBytes"])
    result["volumes"] = [numeric(v, ["totalBytes", "availableBytes"]) for v in pressure.get("volumes", [])[:16]]
    print("Storage pressure: " + json.dumps(result, allow_nan=False))
except (ValueError, KeyError, TypeError, AttributeError, OverflowError):
    sys.exit("Storage pressure diagnostics unavailable")
' >&2 || echo "Storage pressure diagnostics unavailable" >&2
  exit 1
fi

# The first suite reads the source catalogue, which the gateway gathers from
# its collector; wait until that answers too.
catalogue_ready=0
for _ in $(seq 1 30); do
  if curl -skf -m 20 -H "Authorization: Bearer $TOKEN" "${URL}/admin/source-descriptors" >/dev/null; then
    catalogue_ready=1
    break
  fi
  sleep 2
done
if [[ "$catalogue_ready" != 1 ]]; then
  echo "The gateway never answered /admin/source-descriptors." >&2
  for log in "$OMNESIS_CONFIG_DIR"/logs/*.log; do
    echo "── ${log##*/}" >&2
    tail -80 "$log" >&2 || true
  done
  exit 1
fi

# Pair a real owner phone; the helper writes its short-lived config owner-only.
node "$ROOT/scripts/ci/native-e2e-pair.mjs" "$URL" "$OMNESIS_CONFIG_DIR/token" "$OMNESIS_CONFIG_DIR/tls/cert.pem" android "$CONFIG_FILE" "$FINGERPRINT"
"$ROOT/scripts/ci/native-live-fixture.sh" seed "$URL" "$CONFIG_FILE"
echo "→ Config written to $CONFIG_FILE (fingerprint=$FINGERPRINT)"

if [[ "$EMULATOR" != off ]]; then
  "$ROOT/scripts/ci/android-sign-in-e2e.sh" run "$URL" "$TOKEN" "$FINGERPRINT" "$CONFIG_FILE"
fi
if [[ "$EMULATOR" == only ]]; then
  echo "✓ Android sign-in E2E complete."
  exit 0
fi

echo "→ Running Android live-gateway E2E (host JVM, real TLS pinning)…"
cd "$ROOT/android"
# shellcheck disable=SC1091
source scripts/android-env.sh
# Every test assumes the gateway config, and a failed assumption is a skip that
# Gradle reports as success. The lane passes only when every test in each class
# ran against the gateway.
run_suite() {
  local module="$1" test_class="$2"
  local test_source="${module#:}/src/test/kotlin/${test_class//.//}.kt"
  local result_xml="${module#:}/build/test-results/testDebugUnitTest/TEST-$test_class.xml"
  rm -f "$result_xml"
  # `--rerun` re-executes only the test task; the compiled classes stay.
  "$GRADLEW" -PomnesisE2e "$module:testDebugUnitTest" --rerun --tests "$test_class"
  python3 - "$result_xml" "$test_source" "$test_class" <<'PY'
import re, sys, xml.etree.ElementTree as ET
result_xml, source, name = sys.argv[1:4]
expected = len(re.findall(r"^\s*@Test\b", open(source).read(), re.M))
suite = ET.parse(result_xml).getroot()
tests, skipped = int(suite.get("tests")), int(suite.get("skipped"))
failed = int(suite.get("failures")) + int(suite.get("errors"))
print(f"{name.rsplit('.', 1)[-1]}: {tests} run, {skipped} skipped, {failed} failed; the class declares {expected}")
if expected == 0 or tests != expected or skipped or failed:
    sys.exit("✗ Android live-gateway E2E did not run every test against the gateway.")
PY
}
run_suite :core-transport dev.omnesis.android.transport.e2e.GatewayLiveE2ETest
run_suite :core-transport dev.omnesis.android.transport.e2e.SourceSettingsLiveE2ETest
run_suite :core-transport dev.omnesis.android.transport.e2e.PrivacyPoliciesLiveE2ETest
run_suite :core-transport dev.omnesis.android.transport.e2e.WatchesLiveE2ETest
run_suite :core-transport dev.omnesis.android.transport.e2e.RecordingsLiveE2ETest
run_suite :core-transport dev.omnesis.android.transport.e2e.AccessLiveE2ETest
run_suite :core-transport dev.omnesis.android.transport.e2e.GatewaySettingsLiveE2ETest
run_suite :core-transport dev.omnesis.android.transport.e2e.FindingThingsLiveE2ETest
run_suite :core-transport dev.omnesis.android.transport.e2e.AddSourceLiveE2ETest
run_suite :core-transport dev.omnesis.android.transport.e2e.SourceAdminLiveE2ETest
run_suite :core-transport dev.omnesis.android.transport.e2e.PicturesLiveE2ETest
run_suite :core-pairing dev.omnesis.android.pairing.e2e.DeviceEnrollmentLiveE2ETest

echo "✓ Android live-gateway E2E complete."
[[ "$EMULATOR" != off ]] || echo "  (signing in through a browser was not tested)"
