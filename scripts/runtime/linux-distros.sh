#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath
# Repeat the installed topology on stock userspace for each supported release.
# The separate systemd VM lane owns login, restart and service transitions.
set -euo pipefail
[[ ${OMNESIS_RUNTIME_MODE:-} == test && ${OMNESIS_TELEMETRY:-} == off ]]
root=$(mktemp -d)
container=
cleanup() {
  if [[ -n $container ]]; then docker rm -f "$container" >/dev/null; fi
  rm -rf -- "$root"
}
trap cleanup EXIT
node scripts/distribution/package.mjs deb --input "$1" --output "$root/debs"
debs=("$root"/debs/*.deb)
[[ ${#debs[@]} == 1 && -f ${debs[0]} ]]
arch=$(dpkg-deb -f "${debs[0]}" Architecture)
case "$arch" in
  arm64) namespace=arm64v8 ;;
  amd64) namespace=amd64 ;;
  *) exit 1 ;;
esac
for image in debian:12-slim debian:13-slim ubuntu:22.04 ubuntu:24.04 ubuntu:26.04; do
  echo "Testing $image"
  container=$(docker run -d --platform "linux/$arch" --network bridge --env OMNESIS_RUNTIME_MODE --env OMNESIS_TELEMETRY \
    --mount "type=bind,src=${debs[0]},dst=/tmp/omnesis.deb,readonly" \
    --mount "type=bind,src=$PWD/scripts/runtime/installed-smoke.mjs,dst=/smoke.mjs,readonly" \
    "$namespace/$image" sleep 900)
  # Only fetch OS dependencies while online. No Omnesis code runs here.
  docker exec -e DEBIAN_FRONTEND=noninteractive "$container" bash -ec '
    apt-get -o Acquire::Retries=3 update -qq
    apt-get install -y --no-install-recommends ca-certificates curl libatomic1 libstdc++6
    useradd -m fixture
  '
  docker network disconnect bridge "$container"
  docker exec "$container" apt-get install -y --no-install-recommends /tmp/omnesis.deb
  # Eager binding catches undefined symbols hidden by Node's lazy dlopen.
  docker exec -e LD_BIND_NOW=1 -u fixture -w /home/fixture -e HOME=/home/fixture "$container" \
    /usr/lib/omnesis/bin/node -e 'require("/usr/lib/omnesis/node_modules/smart-whisper/build/Release/smart-whisper.node")'
  docker exec -u fixture -w /home/fixture -e HOME=/home/fixture "$container" \
    /usr/lib/omnesis/bin/node /smoke.mjs --cli /usr/bin/omnesis --version "$2"
  docker rm -f "$container" >/dev/null
  container=
done
