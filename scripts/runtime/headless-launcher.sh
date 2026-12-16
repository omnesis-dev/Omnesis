#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# Keep the binary and CLI in the same installation, including through Homebrew
# or administrator-created aliases. macOS lacks GNU readlink -f on older hosts.
set -eu
launcher=$0
hops=0
while [ -L "$launcher" ]; do
  hops=$((hops + 1))
  [ "$hops" -le 40 ] || exit 1
  link=$(/usr/bin/readlink "$launcher")
  case "$link" in
    /*) launcher=$link ;;
    *) launcher=$(/usr/bin/dirname "$launcher")/$link ;;
  esac
done
root=$(CDPATH= cd -P "$(/usr/bin/dirname "$launcher")/.." && pwd -P)
PATH="$root/bin:${PATH:-/usr/bin:/bin}"
OMNESIS_RUNTIME_MODE="${OMNESIS_RUNTIME_MODE-production}"
export PATH OMNESIS_RUNTIME_MODE
exec "$root/bin/node" "$root/packages/cli/dist/index.js" "$@"
