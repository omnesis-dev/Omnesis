#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath
#
# Single-host install → update → forward repair, under the host's real supervisor
# (systemd user units on Linux, launchd in the login session on macOS).
#
#   E2E_WORK=<scratch dir> scripts/install-e2e/single-host.sh
#
# 1. The candidate (this checkout) becomes release vN in a fixture remote and
#    is installed fresh with its own install.sh, gateway and collector both,
#    where Go does not work: its build downloads the pinned Go toolchain and
#    builds the gateway's Tailscale helper, so the gateway offers its own
#    Tailscale device.
# 2. An invented Obsidian vault is added and synced, so there is data to keep.
# 3. vN+1 (the same code, the next version) is published; re-running install.sh
#    hands off to `omnesis update`, which must land it: both daemons restarted,
#    same collector device, same documents, the known search hit, no pre-update
#    backup by default, no new doctor failures, and the Tailscale helper rebuilt
#    at the new version.
# 4. vN+2, whose gateway exits during boot, is published; `omnesis update` must
#    fail and retain vN+2 without starting the older reader. A subsequent good
#    release repairs forward, retaining the same documents and collector device.
#
# Runs on a disposable CI machine: it installs into $HOME and registers real
# user services. Do not run it on a machine you use.
set -euo pipefail

E2E_WORK="${E2E_WORK:?set E2E_WORK}"
# shellcheck source=scripts/install-e2e/lib.sh
. "$(dirname "$0")/lib.sh"

[ -n "${CI:-}" ] || die "single-host.sh installs into \$HOME and registers services; it runs on CI machines only"

# A machine without a usable Go: a `go` first on PATH that always fails, so the source
# build downloads the pinned toolchain.
NO_GO="$E2E_WORK/no-go"
mkdir -p "$NO_GO"
printf '#!/bin/sh\nexit 127\n' >"$NO_GO/go"
chmod +x "$NO_GO/go"
export PATH="$NO_GO:$PATH"

GATEWAY_URL="https://localhost:7600"
FIXTURE_DIR="$E2E_WORK/fixture"
REMOTE="$FIXTURE_DIR/omnesis.git"
SOURCE_DIR="$HOME/omnesis"

installer() {
  OMNESIS_REPO_URL="file://$REMOTE" redacted sh "$E2E_ROOT/scripts/install.sh" "$@"
}

# The source build made the Tailscale helper at `version`, and the gateway offers its own
# Tailscale device.
expect_tailscale_helper() {
  local version="$1" helper="$SOURCE_DIR/packages/tailnet-helper/dist/bin/omnesis-tailnet"
  [ -x "$helper" ] || die "the build left no Tailscale helper at $helper"
  [ "$("$helper" -version)" = "$version" ] || die "the Tailscale helper is not v$version"
  node -e 'fetch(process.argv[1]).then((r) => r.json()).then((h) => process.exit(h.tailscaleEmbed === true ? 0 : 1), () => process.exit(1))' \
    "$GATEWAY_URL/health" || die "the gateway does not offer its own Tailscale device"
}

# The gateway's self-signed certificate is what the probe verifies against.
use_gateway_ca() {
  export NODE_EXTRA_CA_CERTS="$CONFIG_DIR/tls/cert.pem"
  [ -s "$NODE_EXTRA_CA_CERTS" ] || die "no gateway certificate at $NODE_EXTRA_CA_CERTS"
}

# macOS: the login keychain is unlocked in the runner's GUI session, so the
# installer takes the macOS Keychain path a real Mac takes. Linux: no Secret
# Service on a headless host, so the passphrase backend, sealed into the
# systemd unit as a credential.
set -- --source-dir "$SOURCE_DIR" --no-model --no-tls --no-prompt --no-modify-path
if [ "$(uname -s)" != Darwin ]; then
  new_passphrase_file
  set -- "$@" --keyring-passphrase-file "$PASSPHRASE_FILE"
fi

group "Fixture: the candidate as release vN"
fixture init --source "$E2E_ROOT" --out "$FIXTURE_DIR" | tee "$E2E_WORK/fixture-init.json"
V_N="$(json_get "$FIXTURE_DIR/fixture.json" 'j.candidateVersion')"
log "candidate is v$V_N"
endgroup

group "Install v$V_N (gateway + collector, supervised)"
installer "$@" || die "the fresh install failed"
use_gateway_ca
probe health --url "$GATEWAY_URL" --expect-version "$V_N" --timeout 120 >/dev/null
expect_tailscale_helper "$V_N"
endgroup

group "Seed an invented vault"
mint_probe_token
COLLECTOR="$(live_collector_name "$GATEWAY_URL" 180)" || die "the gateway lists no connected collector"
make_vault "$E2E_WORK/vault"
SOURCE_ID="$(add_vault "$COLLECTOR" "$E2E_WORK/vault")"
redacted "$OMNESIS" sources sync "$SOURCE_ID" --wait --timeout 300 || die "the vault did not sync"
snapshot_with_hit before "$GATEWAY_URL"
endgroup

group "Update to vN+1 by re-running install.sh"
V_N1="$(fixture next-version --remote "$REMOTE")"
fixture release --remote "$REMOTE" --version "$V_N1" >"$E2E_WORK/release-n1.json"
installer --no-prompt || die "re-running install.sh did not update to v$V_N1"
probe health --url "$GATEWAY_URL" --expect-version "$V_N1" --timeout 180 >/dev/null
expect_tailscale_helper "$V_N1"
wait_collector_live "$GATEWAY_URL" "$COLLECTOR"
redacted "$OMNESIS" sources sync "$SOURCE_ID" --wait --timeout 300 || die "the vault did not sync after the update"
snapshot_with_hit updated "$GATEWAY_URL"
probe compare --before "$E2E_WORK/before.json" --after "$E2E_WORK/updated.json" \
  --expect-version "$V_N1" --expect-restart gateway,collector --expect-title "$SEARCH_TITLE"
[ "$(json_get "$E2E_WORK/before.json" 'j.preUpdateBackups')" = "$(json_get "$E2E_WORK/updated.json" 'j.preUpdateBackups')" ] || die "the default update created a pre-update backup"
endgroup

group "A broken vN+2 must require forward repair"
V_N2="$(fixture next-version --remote "$REMOTE")"
fixture release --remote "$REMOTE" --version "$V_N2" --base "v$V_N1" --break gateway-boot >"$E2E_WORK/release-n2.json"
set +e
"$OMNESIS" update --yes 2>&1 | tee "$E2E_WORK/broken-update.log" | redact
status=${PIPESTATUS[0]}
set -e
[ "$status" -ne 0 ] || die "updating to the broken v$V_N2 reported success"
grep -q "repair forward" "$E2E_WORK/broken-update.log" || die "the failed update did not require forward repair"
if grep -q "Rolled back to" "$E2E_WORK/broken-update.log"; then
  die "the failed runtime update selected an older reader"
fi
# The target must have built and reached its first gateway start attempt.
if grep -q "npm run build\` failed" "$E2E_WORK/broken-update.log"; then
  die "v$V_N2 failed to build, so the runtime boundary was not exercised"
fi
N1_COMMIT="$(json_get "$E2E_WORK/release-n1.json" 'j.commit')"
N2_COMMIT="$(json_get "$E2E_WORK/release-n2.json" 'j.commit')"
[ "$(git -C "$SOURCE_DIR" rev-parse HEAD)" = "$N2_COMMIT" ] || die "the broken target checkout was not retained"
[ "$(json_get "$CONFIG_DIR/update-state.json" 'j.phase')" = runtime-starting ] || die "the runtime boundary was not retained"
[ "$(json_get "$CONFIG_DIR/update-state.json" 'j.targetCommit')" = "$N2_COMMIT" ] || die "the runtime boundary names another target"
[ "$(json_get "$CONFIG_DIR/update-state.json" 'j.lastCompletedCommit')" = "$N1_COMMIT" ] || die "the healthy baseline was incorrectly advanced"
if probe health --url "$GATEWAY_URL" --expect-version "$V_N1" --timeout 3 >/dev/null 2>&1; then
  die "an older gateway reader was restarted after the target launch"
fi
endgroup

group "Repair forward with a good vN+3"
V_N3="$(fixture next-version --remote "$REMOTE")"
fixture release --remote "$REMOTE" --version "$V_N3" --base "v$V_N1" >"$E2E_WORK/release-n3.json"
"$OMNESIS" update --yes 2>&1 | tee "$E2E_WORK/forward-repair.log" | redact
probe health --url "$GATEWAY_URL" --expect-version "$V_N3" --timeout 180 >/dev/null
expect_tailscale_helper "$V_N3"
N3_COMMIT="$(json_get "$E2E_WORK/release-n3.json" 'j.commit')"
[ "$(git -C "$SOURCE_DIR" rev-parse HEAD)" = "$N3_COMMIT" ] || die "the forward repair did not retain its target"
[ "$(json_get "$CONFIG_DIR/update-state.json" 'j.phase')" = complete ] || die "forward repair did not complete"
[ "$(json_get "$CONFIG_DIR/update-state.json" 'j.commit')" = "$N3_COMMIT" ] || die "completed repair names another target"
wait_collector_live "$GATEWAY_URL" "$COLLECTOR"
redacted "$OMNESIS" sources sync "$SOURCE_ID" --wait --timeout 300 || die "the vault did not sync after forward repair"
snapshot_with_hit repaired "$GATEWAY_URL"
probe compare --before "$E2E_WORK/updated.json" --after "$E2E_WORK/repaired.json" \
  --expect-version "$V_N3" --expect-restart gateway,collector --expect-title "$SEARCH_TITLE"
endgroup

log "install v$V_N → update v$V_N1 → broken v$V_N2 held → forward repair v$V_N3: all held"
