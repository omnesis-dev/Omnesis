#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath
#
# Disposable VMs only. Installs real user services and packages. The release
# archive must be the build of this checkout for this machine.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true || ${OMNESIS_DISPOSABLE_VM:-} == 1 ]]
[[ ${OMNESIS_RUNTIME_MODE:-} == test && ${OMNESIS_TELEMETRY:-} == off ]]
[[ $(id -u) != 0 && -z ${OMNESIS_CONFIG_DIR:-} ]]
[[ ! -e $HOME/.config/omnesis && ! -e $HOME/.local/bin/omnesis && ! -e $HOME/omnesis ]]
[[ ! -e $HOME/.config/systemd/user/omnesis-gateway.service && ! -e $HOME/.config/systemd/user/omnesis-collector.service ]]
[[ ! -e $HOME/Library/LaunchAgents/dev.omnesis.gateway.plist && ! -e $HOME/Library/LaunchAgents/dev.omnesis.collector.plist ]]

archives=$(cd "$1" && pwd -P)
E2E_WORK=$(cd "$(mktemp -d)" && pwd -P)
# shellcheck source=scripts/install-e2e/lib.sh
. "$(dirname "$0")/../install-e2e/lib.sh"
cd "$E2E_ROOT"
export OMNESIS_GATEWAY_URL=https://localhost:18676 OMNESIS_E2E_DISABLE_RELEASE_CHECK=1
export HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_ANALYTICS=1 HOMEBREW_NO_INSTALL_CLEANUP=1
os=$(uname -s)
source_bin=$OMNESIS
remote="$E2E_WORK/fixture/omnesis.git"
installer() {
  OMNESIS_REPO_URL="file://$remote" redacted sh "$E2E_ROOT/scripts/install.sh" "$@"
}

group "Install the candidate from a local source release"
fixture init --source "$E2E_ROOT" --out "$E2E_WORK/fixture"
version=$(json_get "$E2E_WORK/fixture/fixture.json" 'j.candidateVersion')
set -- --method source --version "$version" --source-dir "$HOME/omnesis" --port 18676 --no-model --no-prompt --no-tls --no-modify-path
if [[ $os == Linux ]]; then
  new_passphrase_file
  set -- "$@" --keyring-passphrase-file "$PASSPHRASE_FILE"
fi
installer "$@"
if [[ $os == Linux ]]; then
  LD_BIND_NOW=1 node -e 'require(process.argv[1])' "$HOME/omnesis/node_modules/smart-whisper/build/Release/smart-whisper.node"
fi
export NODE_EXTRA_CA_CERTS="$CONFIG_DIR/tls/cert.pem"
probe health --url "$OMNESIS_GATEWAY_URL" --expect-version "$version" --timeout 120
mint_probe_token
assert_gateway_telemetry_off "$OMNESIS_GATEWAY_URL"
collector=$(live_collector_name "$OMNESIS_GATEWAY_URL" 180)
make_vault "$E2E_WORK/vault"
vault=$(add_vault "$collector" "$E2E_WORK/vault")
redacted "$OMNESIS" sources sync "$vault" --wait --timeout 300
snapshot_with_hit initial "$OMNESIS_GATEWAY_URL"
endgroup

group "Install packages alongside the running source installation"
# Use the actual global launcher and its cold cache. Once seeded, the services
# must be able to restart without access to the original archive.
node scripts/distribution/package.mjs npm --input "$archives" --output "$E2E_WORK/npm"
npm install --global --prefix "$E2E_WORK/prefix" --ignore-scripts --offline --no-fund --no-audit "$E2E_WORK/npm/omnesis-omnesis-$version.tgz"
npm_bin="$E2E_WORK/prefix/bin/omnesis"
runtime="$archives/Omnesis-$version-$(node -p 'process.platform+"-"+process.arch').tar.gz"
[[ $(OMNESIS_RUNTIME_ARCHIVE="$runtime" "$npm_bin" --version) == "$version" ]]
if [[ $os == Linux ]]; then
  [[ ! -e /usr/bin/omnesis && ! -e /usr/lib/omnesis ]]
  node scripts/distribution/package.mjs deb --input "$archives" --output "$E2E_WORK/deb"
  sudo apt-get install --no-install-recommends -y "$E2E_WORK"/deb/omnesis_*.deb
  [[ $(/usr/bin/omnesis --version) == "$version" ]]
fi
brew_bin="$(brew --prefix)/opt/omnesis/libexec/bin/omnesis"
[[ $("$brew_bin" --version) == "$version" ]]
endgroup

# Read back the active service definitions directly. A successful CLI return
# or a healthy gateway alone cannot tell two same-version installations apart.
assert_owner() {
  local method="$1" name unit
  [[ $method != npm ]] || method=npm-platform
  node -e '
    const record = JSON.parse(require("node:fs").readFileSync(process.argv[1]));
    const [method, launcher] = process.argv.slice(2);
    if (record.phase !== "configured" || record.role !== "both" ||
        record.method !== method || record.launcher !== launcher)
      throw Error("Wrong service owner or role");
  ' "$CONFIG_DIR/headless-setup.json" "$method" "$OMNESIS"
  for name in gateway collector; do
    if [[ $os == Darwin ]]; then
      unit="$HOME/Library/LaunchAgents/dev.omnesis.$name.plist"
    else
      unit="$HOME/.config/systemd/user/omnesis-$name.service"
    fi
    grep -Fq "$OMNESIS" "$unit" || die "Wrong $name launcher for $method"
  done
}

pids() {
  "$OMNESIS" service status --json | node -e '
    const {items} = JSON.parse(require("node:fs").readFileSync(0));
    for (const component of ["gateway", "collector"]) {
      const service = items.find(i => i.component === component);
      if (!service?.pid || service.state !== "running") throw Error(component + " not running");
      process.stdout.write(String(service.pid) + " ");
    }
  '
}

previous=initial
current=source
move() {
  local method=$1 target=$2 expected=$3 name="$current-$1-$3" old=$OMNESIS before after
  group "$current to $method ($expected)"
  before=$(pids)
  redacted "$old" update --method "$method" --target-bin "$target" --dry-run
  [[ $(pids) == "$before" ]] || die "Preview restarted services"
  redacted "$old" update --method "$method" --target-bin "$target" --yes
  OMNESIS=$target
  [[ $method != source ]] || OMNESIS=$source_bin
  assert_owner "$method"
  probe health --url "$OMNESIS_GATEWAY_URL" --expect-version "$expected" --timeout 120
  wait_collector_live "$OMNESIS_GATEWAY_URL" "$collector"
  after=$(pids)
  if redacted "$old" update --method "$method" --target-bin "$target" --yes; then
    die "Previous owner could still switch the running services"
  fi
  [[ $(pids) == "$after" ]] || die "Rejected update changed service PIDs"
  assert_owner "$method"
  redacted "$OMNESIS" sources sync "$vault" --wait --timeout 180
  snapshot_with_hit "$name" "$OMNESIS_GATEWAY_URL"
  probe compare --before "$E2E_WORK/$previous.json" --after "$E2E_WORK/$name.json" \
    --expect-version "$expected" --expect-restart gateway,collector --expect-title "$SEARCH_TITLE"
  [[ $(json_get "$E2E_WORK/$name.json" 'j.preUpdateBackups') -gt 0 ]] || die "Missing backup"
  current=$method
  previous=$name
  endgroup
}

# Traverse every directed pair on each OS, carrying the same data throughout.
if [[ $os == Linux ]]; then
  set -- npm source brew source apt npm brew npm apt brew apt source
else
  set -- npm source brew npm brew source
fi
for method in "$@"; do
  case $method in
    npm) move npm "$npm_bin" "$version" ;;
    brew) move brew "$brew_bin" "$version" ;;
    apt) move apt /usr/bin/omnesis "$version" ;;
    source) move source "$source_bin" "$version" ;;
  esac
done

# Use a synthetic patch release to exercise version ordering, independent of
# the historical compatibility gate. A refused downgrade must not stop either
# daemon, change the owner or break existing credentials.
move npm "$npm_bin" "$version"
next=$(fixture next-version --remote "$remote")
fixture release --remote "$remote" --version "$next"
installer --prepare-source --version "$next" --source-dir "$HOME/next" --no-prompt
move source "$HOME/next/.git/omnesis-bin/omnesis" "$next"
before=$(pids)
if redacted "$OMNESIS" update --method npm --target-bin "$npm_bin" --yes >"$E2E_WORK/downgrade.log"; then
  die "An older package replaced a newer release"
fi
grep -iq downgrade "$E2E_WORK/downgrade.log" || die "Update failed for the wrong reason"
[[ $(pids) == "$before" ]] || die "Rejected downgrade restarted services"
assert_owner source
snapshot_with_hit held "$OMNESIS_GATEWAY_URL"
probe compare --before "$E2E_WORK/$previous.json" --after "$E2E_WORK/held.json" \
  --expect-version "$next" --expect-title "$SEARCH_TITLE"
assert_gateway_telemetry_off "$OMNESIS_GATEWAY_URL"
