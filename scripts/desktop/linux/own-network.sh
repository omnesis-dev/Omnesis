#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# Runs a command on a network with nothing but this computer in it, so that whatever it starts can
# only reach what it starts:
#   own-network.sh <command…>
# Names are asked from 127.0.0.1:53, which the command may serve itself, and OMNESIS_JOURNEYS_TRUST
# names the file of certificate authorities this computer trusts, which it may add to. Nothing of
# this lasts or is seen outside. It needs no root, only unprivileged user namespaces.
set -euo pipefail

authorities=/etc/ssl/certs/ca-certificates.crt

if [[ ${1:-} != --inside ]]; then
  state=$(mktemp -d)
  trap 'rm -rf "$state"' EXIT
  cp -L "$authorities" "$state/authorities.crt"
  unshare --user --map-current-user --keep-caps --net --mount "$0" --inside "$state" "$@"
  exit
fi

state=$2
shift 2
ip link set lo up
printf 'nameserver 127.0.0.1\noptions ndots:0 timeout:2 attempts:2\n' >"$state/resolv.conf"
printf 'hosts: files dns\n' >"$state/nsswitch.conf"
printf '127.0.0.1 localhost %s study-computer\n::1 localhost\n' "$(uname -n)" >"$state/hosts"
for name in resolv.conf nsswitch.conf hosts; do
  mount --bind "$state/$name" "$(realpath "/etc/$name")"
done
mount --bind "$state/authorities.crt" "$authorities"
export OMNESIS_JOURNEYS_TRUST=$authorities
exec "$@"
