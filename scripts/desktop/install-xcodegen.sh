#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath
set -euo pipefail

# Intel Homebrew can build from source for the entire diagnostic job.
# Use the same universal binary and digest as the release workflow.
XCODEGEN_VERSION=2.48.0
XCODEGEN_SHA256=620c9f0dc10849f94728ab5df52d225ebab8187439dd6fee1925e59e80dff892
archive="$RUNNER_TEMP/xcodegen.zip"
curl --fail --silent --show-error --location --proto '=https' --retry 2 --max-time 60 \
  --output "$archive" "https://github.com/yonaskolb/XcodeGen/releases/download/${XCODEGEN_VERSION}/xcodegen.zip"
echo "${XCODEGEN_SHA256}  ${archive}" | shasum -a 256 --check
unzip -q "$archive" -d "$RUNNER_TEMP"
test -x "$RUNNER_TEMP/xcodegen/bin/xcodegen"
echo "$RUNNER_TEMP/xcodegen/bin" >> "$GITHUB_PATH"
