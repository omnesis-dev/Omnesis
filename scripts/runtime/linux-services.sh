#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath
# Use only in a disposable VM. Test the real APT client and a fresh login,
# including service ownership after removing and reinstalling the units.
set -euo pipefail
[[ ${OMNESIS_RUNTIME_MODE:-} == test && ${OMNESIS_TELEMETRY:-} == off ]]
[[ ${GITHUB_ACTIONS:-} == true || ${OMNESIS_DISPOSABLE_VM:-} == 1 ]]
[[ ! -e /usr/bin/omnesis && ! -e /usr/lib/omnesis ]]
root=$(mktemp -d)
chmod 755 "$root"
if [[ $1 == --feed ]]; then
  # Offline VM without Node. Receive the already signed fixture over stdin.
  version=$2
  tar xf - -C "$root"
else
  version=$(node -p 'require("./packages/cli/package.json").version')
  cp "$1"/Omnesis-*-linux-*.tar.gz "$root/runtime.tar.gz"
  export GNUPGHOME="$root/keys"
  mkdir -m 700 "$GNUPGHOME"
  gpg --batch --passphrase '' --quick-gen-key 'Package Fixture <fixture@example.org>' ed25519 sign 1d
  fingerprint=$(gpg --batch --with-colons --list-keys | awk -F: '$1=="fpr"{print $10; exit}')
  node scripts/distribution/package.mjs deb --input "$1" --output "$root/debs"
  node scripts/distribution/package.mjs apt --input "$root/debs" --output "$root/feed" \
    --base-url "file://$root/feed" --signing-key "$fingerprint"
fi
chmod -R a+rX "$root/feed"
cat > "$root/local.list" <<LIST
deb [signed-by=$root/feed/omnesis-archive-keyring.gpg] file://$root/feed stable main
LIST
mkdir "$root/lists"
apt=(sudo apt-get -o Dir::Etc::sourcelist="$root/local.list" -o Dir::Etc::sourceparts=- -o Dir::State::lists="$root/lists")
"${apt[@]}" update
"${apt[@]}" install --no-install-recommends -y "omnesis=$version-1"
user=omnesisfixture$$
sudo useradd -m -s /bin/bash "$user"
sudo install -o "$user" -m 600 "$root/runtime.tar.gz" "/home/$user/runtime.tar.gz"
sudo loginctl enable-linger "$user"
uid=$(id -u "$user")
sudo systemctl start "user@$uid.service"
sudo -H -u "$user" env -i HOME="/home/$user" USER="$user" PATH=/usr/bin:/bin \
  XDG_RUNTIME_DIR="/run/user/$uid" OMNESIS_RUNTIME_MODE=test OMNESIS_TEST_INSTANCE=1 \
  OMNESIS_TELEMETRY=off OMNESIS_GATEWAY_URL=https://127.0.0.1:18675 \
  bash -seu -- "$version" <<'TEST'
cd "$HOME"
[[ $(omnesis --version) == "$1" ]]
[[ ! -e .config/omnesis ]]
systemctl --user set-environment OMNESIS_RUNTIME_MODE=test OMNESIS_TEST_INSTANCE=1 OMNESIS_TELEMETRY=off OMNESIS_BIND=127.0.0.1 OMNESIS_E2E_DISABLE_RELEASE_CHECK=1
umask 077
head -c 40 /dev/urandom | base64 > secret
setup=(omnesis setup --role gateway --port 18675 --keyring-passphrase-file "$HOME/secret" --no-prompt --no-model)
health() {
  systemctl --user is-active omnesis-gateway
  if systemctl --user is-active omnesis-collector; then exit 1; fi
  curl -kfsS --retry 60 --retry-delay 1 --retry-connrefused https://127.0.0.1:18675/health |
    /usr/lib/omnesis/bin/node -e '
      const body = JSON.parse(require("node:fs").readFileSync(0));
      if (body.status !== "ok" || body.version !== process.argv[1]) process.exit(1);
    ' "$1"
}
"${setup[@]}" > setup.log
health "$1"
pid=$(systemctl --user show -p MainPID --value omnesis-gateway)
omnesis update --dry-run | grep 'No newer version in apt'
"${setup[@]}" | grep 'Already configured'
if omnesis setup --role both --no-prompt --no-model; then exit 1; fi
[[ $pid == "$(systemctl --user show -p MainPID --value omnesis-gateway)" ]]
systemctl --user restart omnesis-gateway
health "$1"
identity=$(stat -c %i .config/omnesis/omnesis.db)
mkdir portable
tar xzf runtime.tar.gz -C portable
other=("$HOME/portable/bin/omnesis" "${setup[@]:1}")
if "${other[@]}" --adopt; then exit 1; fi
omnesis uninstall --yes
[[ -e .config/omnesis/headless-setup.json ]]
[[ ! -e .config/systemd/user/omnesis-gateway.service ]]
"${setup[@]}" > setup.log
health "$1"
[[ $identity == "$(stat -c %i .config/omnesis/omnesis.db)" ]]
omnesis uninstall --yes
if "${other[@]}"; then exit 1; fi
"${other[@]}" --adopt > adopt.log
health "$1"
[[ $identity == "$(stat -c %i .config/omnesis/omnesis.db)" ]]
if omnesis uninstall --yes; then exit 1; fi
systemctl --user is-active omnesis-gateway
"$HOME/portable/bin/omnesis" uninstall --yes
TEST
sudo loginctl disable-linger "$user"
sudo apt-get remove -y omnesis
sudo test -f "/home/$user/.config/omnesis/omnesis.db"
# Keep space for the isolated Desktop container in the next job step.
sudo -H -u "$user" rm -rf -- "/home/$user/portable" "/home/$user/runtime.tar.gz"
rm -rf -- "$root/feed" "$root/debs" "$root/runtime.tar.gz"
