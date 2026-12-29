#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# Install Ubuntu packages on a Linux CI runner, with every apt call bounded:
#
#   scripts/ci/apt-install.sh <package...>
#
# apt's Acquire::Retries repeats a request that fails, but a connection that
# stalls without failing waits as long as the job lets it: `apt-get update` has
# printed nothing for 43 minutes until the job's limit cancelled it (#2426).
# So each connection here gives up after APT_IO_TIMEOUT_SECONDS without data,
# each `apt-get update` and `apt-get install` ends after a limit of its own,
# and an attempt that failed or ran out of time is made once more, reading
# fresh indexes. A mirror that is slow but sends data is not interrupted by the
# connection timeout; the per-call limits sit well above the slowest successful
# runs measured (update 2m43s, install 6m48s at 80 kB/s).
#
# APT_UPDATE_SECONDS, APT_INSTALL_SECONDS and APT_ATTEMPTS change the limits
# and the number of attempts.
set -euo pipefail

if [[ $# -eq 0 ]]; then
  echo "usage: $0 <package...>" >&2
  exit 64
fi

update_seconds=${APT_UPDATE_SECONDS:-240}
install_seconds=${APT_INSTALL_SECONDS:-600}
io_seconds=${APT_IO_TIMEOUT_SECONDS:-30}
attempts=${APT_ATTEMPTS:-2}
options=(
  -o Acquire::Retries=3
  -o "Acquire::http::Timeout=$io_seconds"
  -o "Acquire::https::Timeout=$io_seconds"
  # A call that ran out of time may leave apt's lock held for a moment.
  -o DPkg::Lock::Timeout=60
)

# timeout runs as root and signals apt-get's whole process group, so the
# download methods apt-get started end with it.
bounded() {
  local seconds=$1 status=0
  shift
  sudo DEBIAN_FRONTEND=noninteractive timeout -k 15 "$seconds" apt-get "${options[@]}" "$@" ||
    status=$?
  if [[ $status -eq 124 || $status -eq 137 ]]; then
    echo "::warning::apt-get $1 did not finish within ${seconds}s." >&2
  fi
  return "$status"
}

attempt=1
until bounded "$update_seconds" update -q &&
  bounded "$install_seconds" install -y --no-install-recommends "$@"; do
  if [[ $attempt -ge $attempts ]]; then
    echo "::error::Installing $* failed $attempts times; the apt-get output above names the step and the mirror that failed or stalled." >&2
    echo "apt's repositories on this runner:" >&2
    apt-cache policy 2>/dev/null | grep -E '^ +[0-9]+ ' >&2 || true
    exit 1
  fi
  echo "Installing the packages failed (attempt $attempt of $attempts); trying again." >&2
  attempt=$((attempt + 1))
done
