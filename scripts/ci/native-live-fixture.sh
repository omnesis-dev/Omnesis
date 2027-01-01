#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# What the live-gateway lanes of both phone apps put beside and on their synth
# gateway (see packages/collector/src/e2e/native-live-fixture.ts).
#
#   native-live-fixture.sh start
#     Before the gateway starts: brings up the scripted servers and writes the
#     gateway's omnesis.json. The caller then sources fixture.env from the
#     directory this prints.
#   native-live-fixture.sh seed <gateway url> <native config>
#     Once the phone is paired: makes the records and names them in its config.
#   native-live-fixture.sh stop
#
# OMNESIS_CONFIG_DIR is the gateway's config directory.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
# shellcheck source=../lib/boot_budget
source "$ROOT/scripts/lib/boot_budget"
DIR="${OMNESIS_CONFIG_DIR:?}-fixture"
LOG="$OMNESIS_CONFIG_DIR/logs/native-live-fixture.log"

stop() {
  if [[ -s "$DIR/pid" ]]; then kill "$(cat "$DIR/pid")" 2>/dev/null || true; fi
  rm -rf "$DIR"
}

case "${1:-}" in
  start)
    stop
    mkdir -p "$DIR" "$(dirname "$LOG")"
    chmod 700 "$DIR"
    nohup node --import tsx packages/collector/src/e2e/native-live-fixture.ts \
      serve "$DIR" "$OMNESIS_CONFIG_DIR" >"$LOG" 2>&1 </dev/null &
    echo $! >"$DIR/pid"
    for _ in $(seq 1 "$(($(gateway_boot_budget_seconds) * 2))"); do
      if [[ -s "$DIR/fixture.json" ]]; then
        echo "$DIR"
        exit 0
      fi
      kill -0 "$(cat "$DIR/pid")" 2>/dev/null || break
      sleep 0.5
    done
    echo "The live-gateway fixture did not start." >&2
    tail -40 "$LOG" >&2
    exit 1
    ;;
  seed)
    # Node gives each address of `localhost` 250 ms to connect before it tries
    # the next. A loaded hosted runner can take longer to reach the gateway.
    if ! NODE_EXTRA_CA_CERTS="$OMNESIS_CONFIG_DIR/tls/cert.pem" \
      node --network-family-autoselection-attempt-timeout=10000 --import tsx packages/collector/src/e2e/native-live-fixture.ts \
      seed "$DIR" "$2" "$OMNESIS_CONFIG_DIR/token" "$3"; then
      tail -40 "$LOG" >&2
      exit 1
    fi
    ;;
  stop) stop ;;
  *)
    echo "usage: native-live-fixture.sh start | seed <gateway url> <native config> | stop" >&2
    exit 2
    ;;
esac
