#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# Installs a desktop package with apt on this system, checks it as an ordinary account, and
# removes it again. For a disposable machine or container: it changes the system it runs on.
#
#   scripts/desktop/linux/verify-package.sh <package.deb>
set -eu
package=$(readlink -f -- "$1")
version=$(dpkg-deb --field "$package" Version)
as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }
install() { as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$@"; }

as_root apt-get -o Acquire::Retries=3 update -qq
# What a desktop has and a server or container may lack.
install dbus dbus-x11 libglib2.0-bin xauth xvfb
install "$package"
test "$(dpkg-query --show --showformat='${Status} ${Version}' omnesis-desktop)" = "install ok installed $version"

set -- xvfb-run -a dbus-run-session -- /usr/lib/omnesis-desktop/runtime/node \
  scripts/desktop/linux/verify-installed.mjs --version "${version%-*}"
if [ "$(id -u)" = 0 ]; then
  useradd --create-home omnesis-verify
  runuser -u omnesis-verify -- env HOME=/home/omnesis-verify "$@"
else
  "$@"
fi

as_root apt-get remove -y omnesis-desktop
for left in /usr/bin/omnesis-desktop /usr/lib/omnesis-desktop /usr/share/applications/dev.omnesis.Omnesis.desktop; do
  if [ -e "$left" ] || [ -L "$left" ]; then
    echo "Removing the package left $left" >&2
    exit 1
  fi
done
# The package has no configuration files, so nothing is left to purge.
if dpkg-query --show omnesis-desktop >/dev/null 2>&1; then
  echo "dpkg still knows the package" >&2
  exit 1
fi
echo "Installed, checked and removed omnesis-desktop $version"
