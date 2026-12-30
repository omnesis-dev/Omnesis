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
# A mirror can also be slow enough that the calls and their retry together
# outlast the job's own limit, which then cancels the job later, in a step that
# has nothing to do with the mirror (#2492). APT_DEADLINE_SECONDS bounds the
# whole script: no call runs past it, and once it has passed the script fails
# here, saying the packages could not be fetched in time. A job derives its
# limit from that deadline.
#
# APT_ARCHIVE_CACHE names a folder of .deb files the job restores from and
# saves to its cache. They are handed to apt before installing, so a slow
# mirror only has to serve the indexes and the packages that changed; apt
# checks every file against the index's checksum and fetches it again when it
# does not match. After a successful install the folder holds exactly what apt
# has kept, less the versions the mirror no longer offers.
#
# APT_UPDATE_SECONDS, APT_INSTALL_SECONDS and APT_ATTEMPTS change the limits
# and the number of attempts.
set -euo pipefail

# The deadline is measured on `date`, so its tests can supply a clock of their
# own and know exactly how much time each call is given.
now() { date +%s; }
started=$(now)

if [[ $# -eq 0 ]]; then
  echo "usage: $0 <package...>" >&2
  exit 64
fi

update_seconds=${APT_UPDATE_SECONDS:-240}
install_seconds=${APT_INSTALL_SECONDS:-600}
io_seconds=${APT_IO_TIMEOUT_SECONDS:-30}
attempts=${APT_ATTEMPTS:-2}
deadline=${APT_DEADLINE_SECONDS:-$((attempts * (update_seconds + install_seconds)))}
cache=${APT_ARCHIVE_CACHE:-}
archives=${APT_ARCHIVES_DIR:-/var/cache/apt/archives}
options=(
  -o Acquire::Retries=3
  -o "Acquire::http::Timeout=$io_seconds"
  -o "Acquire::https::Timeout=$io_seconds"
  # The descriptions' translations are never read here, and are a sixth of
  # what `apt-get update` fetches.
  -o Acquire::Languages=none
  -o APT::Keep-Downloaded-Packages=true
  # A call that ran out of time may leave apt's lock held for a moment.
  -o DPkg::Lock::Timeout=60
)

# timeout runs as root and signals apt-get's whole process group, so the
# download methods apt-get started end with it. A call gets its own limit or
# what is left before the deadline, whichever is shorter.
bounded() {
  local limit=$1 status=0 seconds
  shift
  seconds=$((deadline - ($(now) - started)))
  ((seconds > 0)) || return 124
  ((seconds < limit)) || seconds=$limit
  sudo DEBIAN_FRONTEND=noninteractive timeout -k 15 "$seconds" apt-get "${options[@]}" "$@" ||
    status=$?
  if [[ $status -eq 124 || $status -eq 137 ]]; then
    echo "::warning::apt-get $1 did not finish within ${seconds}s." >&2
  fi
  return "$status"
}

repositories() {
  echo "apt's repositories on this runner:" >&2
  apt-cache policy 2>/dev/null | grep -E '^ +[0-9]+ ' >&2 || true
}

shopt -s nullglob
if [[ -n $cache ]]; then
  kept=("$cache"/*.deb)
  if ((${#kept[@]})); then
    sudo cp -t "$archives" -- "${kept[@]}"
    echo "Handed apt ${#kept[@]} packages kept from earlier runs."
  fi
fi

attempt=1
until bounded "$update_seconds" update -q &&
  bounded "$install_seconds" install -y --no-install-recommends "$@"; do
  if (($(now) - started >= deadline)); then
    echo "::error::Installing $* did not finish within ${deadline}s, the time this job allows for its packages (attempt $attempt of $attempts). The Ubuntu mirror was too slow: the apt-get output above shows what it fetched and how fast. Failing here rather than letting the job run out of time later." >&2
    repositories
    exit 1
  fi
  if [[ $attempt -ge $attempts ]]; then
    echo "::error::Installing $* failed $attempts times; the apt-get output above names the step and the mirror that failed or stalled." >&2
    repositories
    exit 1
  fi
  echo "Installing the packages failed (attempt $attempt of $attempts); trying again." >&2
  attempt=$((attempt + 1))
done

if [[ -n $cache ]]; then
  # autoclean only reads the indexes; it removes the versions they no longer offer.
  sudo apt-get -q autoclean >/dev/null || true
  mkdir -p "$cache"
  rm -f -- "$cache"/*.deb
  fetched=("$archives"/*.deb)
  if ((${#fetched[@]})); then cp -t "$cache" -- "${fetched[@]}"; fi
  echo "Kept ${#fetched[@]} packages for the next run."
fi
