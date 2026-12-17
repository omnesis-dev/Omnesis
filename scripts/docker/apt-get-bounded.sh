#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# apt-get for image builds, with every download bounded in wall-clock time. The
# Dockerfiles bind-mount it into the RUN steps that install packages, so it
# never lands in an image:
#
#   sh /tmp/apt-get-bounded.sh update
#   sh /tmp/apt-get-bounded.sh install -y --no-install-recommends curl
#
# apt's own limits bound a mirror that is gone: Acquire::http::Timeout (30 s by
# default) ends a wait in which no byte arrives, and Acquire::Retries (3 by
# default) tries the file again. Neither bounds a mirror that keeps a request
# open while sending next to nothing, because every byte restarts the timeout;
# such a mirror holds apt-get, and the image build, until the job limit. So each
# download runs under `timeout`. One that has not finished after
# APT_BOUNDED_SECONDS is stopped and started again on a fresh connection, at most
# APT_BOUNDED_ATTEMPTS times in all, and then fails with an error that says so.
#
# A healthy download in these images takes seconds. The largest, the build
# stage's compiler toolchain of about 85 MB, fits in one 300 s attempt at
# 2.5 Mbit/s. An attempt that is stopped keeps what it fetched (finished
# packages stay in apt's cache and a partial one resumes), so across three
# attempts it still arrives at under 1 Mbit/s. A stuck mirror costs at most
# 15 minutes per fetch. A missing package can also require a bounded index
# refresh between attempts.
#
# `install` and `upgrade` fetch their packages with --download-only under that
# bound, then run for real with every package already in the cache, so a timeout
# never interrupts dpkg.
set -u

seconds="${APT_BOUNDED_SECONDS:-300}"
attempts="${APT_BOUNDED_ATTEMPTS:-3}"
pause="${APT_BOUNDED_RETRY_PAUSE:-15}"

bounded_apt() {
  # timeout signals the entire process group, including apt's download methods.
  timeout --kill-after=10 "$seconds" apt-get "$@"
}

fetch() (
  errors=""
  case "${1:-}" in
    install | upgrade | dist-upgrade | full-upgrade)
      errors=$(mktemp) || exit 1
      trap 'rm -f "$errors"' EXIT
      export LC_ALL=C
      ;;
  esac
  attempt=1
  while :; do
    if [ -n "$errors" ]; then
      bounded_apt "$@" 2>"$errors"
      status=$?
      cat "$errors" >&2
    else
      bounded_apt "$@"
      status=$?
    fi
    case "$status" in
      100)
        # A mirror can drop a superseded .deb after we read its index.
        # Retrying that URL cannot help. Refresh the signed indexes before
        # asking apt to resolve the original packages again.
        [ -n "$errors" ] || return 100
        [ "$attempt" -lt "$attempts" ] || return 100
        grep -Eq '^(E|Error): Failed to fetch .*\.deb[[:space:]]+404[[:space:]]' "$errors" || return 100
        echo "Package missing from mirror (attempt $attempt of $attempts). Refreshing indexes." >&2
        sleep "$((pause * attempt))"
        bounded_apt update --error-on=any -o Acquire::http::No-Cache=true || return
        attempt=$((attempt + 1))
        continue
        ;;
      124 | 137) ;;
      *) return "$status" ;;
    esac
    if [ "$attempt" -ge "$attempts" ]; then
      echo "apt-get $* did not finish within ${seconds}s, $attempts times; the package mirror is not answering. The lines above name the files it was fetching." >&2
      return 124
    fi
    echo "apt-get $* did not finish within ${seconds}s (attempt $attempt of $attempts); trying again." >&2
    attempt=$((attempt + 1))
  done
)

case "${1:-}" in
  update)
    # A plain `apt-get update` that cannot reach the mirror only warns and exits
    # 0, and the install that follows then finds no packages. --error-on=any
    # makes a failed index fetch exit 100, which here is the mirror being
    # unreachable, so it is tried again after a pause.
    shift
    try=1
    while :; do
      fetch update --error-on=any "$@"
      status=$?
      [ "$status" -eq 100 ] || exit "$status"
      if [ "$try" -ge "$attempts" ]; then
        echo "apt-get update could not fetch every package index, $attempts times; the package mirror is not reachable. The Err: lines above name it." >&2
        exit 100
      fi
      echo "apt-get update could not fetch every package index (attempt $try of $attempts); trying again in $((pause * try))s." >&2
      sleep $((pause * try))
      try=$((try + 1))
    done
    ;;
  install | upgrade | dist-upgrade | full-upgrade)
    fetch "$@" --download-only || exit
    exec apt-get "$@"
    ;;
  *)
    fetch "$@"
    ;;
esac
