#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# Install Playwright's Chromium and the system packages it needs on a Linux CI
# runner. The arguments are the Playwright command to use, so the browser
# revision matches the library that launches it:
#
#   scripts/ci/playwright-chromium.sh npx playwright
#   scripts/ci/playwright-chromium.sh npm exec --workspace packages/collector -- playwright
#
# `playwright install-deps` runs `apt-get update` and `apt-get install`, which
# read the runner's Ubuntu mirrors. When one of them is unreachable, or answers
# 404 for an index while it syncs, apt-get exits 100 and the job fails before
# any test runs. apt already retries each file a few times within seconds; a
# mirror that stays away for minutes outlasts those tries. So the package step
# is tried again a bounded number of times, waiting longer each time, and
# re-runs apt-get update so the next try reads fresh indexes. The browser
# download that follows comes from Playwright's own servers and is not retried
# here.
#
# A runner can also come up with no Ubuntu archive in its apt sources at all, so
# `apt-get update` reads only the third-party repositories and every Ubuntu
# package is "unable to locate" however often it is tried (#1363). Before
# installing, the script asks apt whether it has an Ubuntu release; when it has
# none, it adds the official archive for the runner's release and architecture.
set -eu

if [ "$#" -eq 0 ]; then
  echo "usage: $0 <playwright command...>" >&2
  exit 64
fi

os_release="${PLAYWRIGHT_DEPS_OS_RELEASE:-/etc/os-release}"
sources_dir="${PLAYWRIGHT_DEPS_APT_SOURCES_DIR:-/etc/apt/sources.list.d}"

# The release lines of `apt-cache policy` carry each repository's origin, so an
# Ubuntu archive shows as `o=Ubuntu`, whatever mirror or file configures it.
has_ubuntu_archive() {
  apt-cache policy | grep -q 'o=Ubuntu,'
}

ensure_ubuntu_archive() {
  [ -r "$os_release" ] || return 0
  id=$(. "$os_release" && echo "${ID:-}")
  codename=$(. "$os_release" && echo "${VERSION_CODENAME:-}")
  [ "$id" = ubuntu ] && [ -n "$codename" ] || return 0
  sudo apt-get update -qq || true
  has_ubuntu_archive && return 0
  case "$(dpkg --print-architecture)" in
    amd64 | i386) uri=http://archive.ubuntu.com/ubuntu ;;
    *) uri=http://ports.ubuntu.com/ubuntu-ports ;;
  esac
  echo "::warning::apt has no Ubuntu archive on this runner; adding $uri for $codename." >&2
  printf 'Types: deb\nURIs: %s\nSuites: %s %s-updates %s-security\nComponents: main universe\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n' \
    "$uri" "$codename" "$codename" "$codename" |
    sudo tee "$sources_dir/omnesis-ubuntu-archive.sources" >/dev/null
}

# Hosted Ubuntu images include Microsoft's feed. A 403 on its InRelease
# blocks apt even when Ubuntu has every package Chromium needs. Set aside
# only dedicated Microsoft lists for the dependency step and its retries.
held=""
restore_sources() {
  [ -n "$held" ] || return 0
  for file in "$held"/*; do
    [ -f "$file" ] || continue
    sudo mv -n "$file" "$sources_dir/"
  done
  sudo rmdir "$held"
  held=""
}

if [ "${GITHUB_ACTIONS:-}" = true ] && [ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] &&
   [ -r "$os_release" ] && ( . "$os_release"; [ "${ID:-}" = ubuntu ] ); then
  trap restore_sources EXIT
  trap 'exit 1' HUP INT TERM
  for file in "$sources_dir"/*.list "$sources_dir"/*.sources; do
    [ -f "$file" ] && [ ! -L "$file" ] || continue
    if awk '
      /^[[:space:]]*#/ { next }
      { for (i = 1; i <= NF; i++) {
          if ($i ~ /^https?:\/\/packages[.]microsoft[.]com\//) microsoft = 1
          else if ($i ~ /^[a-zA-Z][a-zA-Z0-9+.-]*:.+/) other = 1
      } }
      END { exit !(microsoft && !other) }
    ' "$file"; then
      if [ -z "$held" ]; then
        held=$(sudo mktemp -d "$sources_dir/.chromium-XXXXXX")
        sudo chmod 755 "$held"
      fi
      sudo mv "$file" "$held/"
    fi
  done
fi

ensure_ubuntu_archive

attempts="${PLAYWRIGHT_DEPS_ATTEMPTS:-4}"
retry_seconds="${PLAYWRIGHT_DEPS_RETRY_SECONDS:-30}"

attempt=1
until "$@" install-deps chromium; do
  if [ "$attempt" -ge "$attempts" ]; then
    echo "::error::Installing Chromium's system packages failed $attempts times; the apt-get output above names the mirror and the file it could not fetch." >&2
    echo "apt's repositories on this runner:" >&2
    apt-cache policy | grep -E '^ +[0-9]+ ' >&2 || true
    exit 1
  fi
  echo "Installing Chromium's system packages failed (attempt $attempt of $attempts); retrying in $((attempt * retry_seconds))s" >&2
  sleep "$((attempt * retry_seconds))"
  attempt=$((attempt + 1))
done

restore_sources
exec "$@" install chromium
