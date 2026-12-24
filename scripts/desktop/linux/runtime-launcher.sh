#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# Starts the bundled command line for the desktop application. The runtime takes its
# identity from the folder of its Node binary, so both always come from this folder.
set -eu
runtime=$(CDPATH='' cd -P -- "$(/usr/bin/dirname -- "$(/usr/bin/readlink -f -- "$0")")" && pwd -P)
exec "$runtime/node" "$runtime/packages/cli/dist/index.js" "$@"
