#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath
#
# docker-pull.sh IMAGE                Retry the original pull (release jobs).
# docker-pull.sh --ci NAME:TAG ...    Preload public bases for native docker build.
# docker-pull.sh --ci NAME@sha256:... Print the immutable reference to run.
set -euo pipefail

ci=false
if [[ ${1:-} == --ci ]]; then
  ci=true
  shift
fi
: "${1:?usage: docker-pull.sh [--ci] IMAGE ...}"

pull() {
  local image=$1 mirror="" attempt
  local delays=(0 15 45)
  if [[ $ci == true ]]; then
    # Never send arbitrary registry or private repository names to the cache.
    if [[ $image =~ ^(node|golang|docker|debian|ubuntu|registry):[a-zA-Z0-9_.-]+$ ]]; then
      mirror="mirror.gcr.io/library/$image"
    elif [[ $image =~ ^(semgrep/semgrep|verdaccio/verdaccio)@sha256:[a-f0-9]{64}$ ]]; then
      mirror="mirror.gcr.io/$image"
    else
      echo "Expected a public CI image" >&2
      return 1
    fi
  fi

  for attempt in 1 2 3; do
    sleep "${delays[$((attempt - 1))]}"
    if docker pull --quiet "$image" >&2; then
      echo "$image"
      return 0
    fi
    echo "docker pull attempt $attempt of 3 failed for $image" >&2
    if [[ -n $mirror ]] && docker pull --quiet "$mirror" >&2; then
      echo "Using Docker Hub cache at $mirror" >&2
      if [[ $image == *@sha256:* ]]; then
        # A digest is scoped to the repository. Run the exact mirrored reference.
        echo "$mirror"
      else
        # The runner's built-in builder reads the daemon's local image store.
        docker tag "$mirror" "$image"
        echo "$image"
      fi
      return 0
    fi
  done
  echo "::error::Could not pull $image after 3 attempts." >&2
  return 1
}

for image in "$@"; do
  pull "$image"
done
