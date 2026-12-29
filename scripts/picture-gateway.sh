#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# A throwaway gateway that holds nothing but the invented pictures, sources and scripted models of
# packages/collector/src/e2e/picture-stage.ts, for the picture journeys of the phone and desktop apps.
#
#   scripts/picture-gateway.sh start <folder>   # always a new gateway
#   scripts/picture-gateway.sh stop <folder>
#
# <folder>/stage.json then says what is in place, and <folder>/env exports the gateway's address,
# token and certificate. OMNESIS_CONFIG_DIR (<folder>/gateway) and OMNESIS_GATEWAY_PORT (17740)
# place the gateway itself; a `models` folder in its config dir survives a start.
set -euo pipefail

action="${1:-}"
folder="${2:-}"
if [[ ! "$action" =~ ^(start|stop)$ || -z "$folder" ]]; then
  echo "usage: scripts/picture-gateway.sh start|stop <folder>" >&2
  exit 2
fi

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "$folder"
folder="$(cd "$folder" && pwd)"
# What reads these paths on Windows does not know the shell's own form of them.
if command -v cygpath >/dev/null; then folder="$(cygpath -ml "$folder")"; fi
export OMNESIS_CONFIG_DIR="${OMNESIS_CONFIG_DIR:-$folder/gateway}"
export OMNESIS_GATEWAY_PORT="${OMNESIS_GATEWAY_PORT:-17740}"
case "$OMNESIS_GATEWAY_PORT" in
  7600 | 27600)
    echo "Refusing port $OMNESIS_GATEWAY_PORT: it belongs to a live or demo gateway." >&2
    exit 2
    ;;
esac
if [[ "$OMNESIS_CONFIG_DIR" -ef "$HOME/.config/omnesis" ]]; then
  echo "Refusing $OMNESIS_CONFIG_DIR: it belongs to a live gateway." >&2
  exit 2
fi

url="https://localhost:$OMNESIS_GATEWAY_PORT"
tsx="$root/node_modules/.bin/tsx"
stage="$root/packages/collector/src/e2e/picture-stage.ts"

stop() {
  if [[ -s "$folder/stage.pid" ]]; then
    local pid
    pid="$(<"$folder/stage.pid")"
    kill "$pid" 2>/dev/null || true
    for ((i = 0; i < 100; i++)); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.1
    done
  fi
  rm -f "$folder/stage.pid" "$folder/stage.json" "$folder/env"
  if [[ -d "$OMNESIS_CONFIG_DIR" ]]; then
    "$root/scripts/synth-gateway.sh" stop >/dev/null 2>&1 || true
  fi
}

stop
[[ "$action" == start ]] || exit 0

if [[ -d "$OMNESIS_CONFIG_DIR" ]]; then
  find "$OMNESIS_CONFIG_DIR" -mindepth 1 -maxdepth 1 -not -name models -exec rm -rf {} +
fi
rm -rf "$folder/cassettes"
mkdir -p "$folder/cassettes" "$OMNESIS_CONFIG_DIR"
cd "$root"
"$tsx" "$stage" cassette "$folder/cassettes"
# How full the machine's disk is has no part in what the journeys prove. The reserve of free space stays.
cat >"$OMNESIS_CONFIG_DIR/omnesis.json" <<'JSON'
{
  "gateway": { "storage": { "maxDiskUsedPercent": 99 } },
  "inference": { "assignments": { "agent": "replay" } }
}
JSON
OMNESIS_EXPERIMENTAL=1 OMNESIS_AGENT_FIXTURE="$folder/cassettes" "$root/scripts/synth-gateway.sh" start --bare

NODE_EXTRA_CA_CERTS="$OMNESIS_CONFIG_DIR/tls/cert.pem" nohup \
  "$tsx" "$stage" "$url" "$OMNESIS_CONFIG_DIR/token" "$folder/stage.json" \
  >"$folder/stage.log" 2>&1 </dev/null &
echo $! >"$folder/stage.pid"
deadline=$((SECONDS + 180))
until [[ -s "$folder/stage.json" ]]; do
  if ! kill -0 "$(<"$folder/stage.pid")" 2>/dev/null || ((SECONDS > deadline)); then
    echo "The pictures were not put in place:" >&2
    tail -40 "$folder/stage.log" >&2
    stop
    exit 1
  fi
  sleep 1
done
(
  umask 077
  printf 'export %s=%q\n' OMNESIS_GATEWAY_URL "$url" \
    OMNESIS_TOKEN "$(<"$OMNESIS_CONFIG_DIR/token")" \
    NODE_EXTRA_CA_CERTS "$OMNESIS_CONFIG_DIR/tls/cert.pem" >"$folder/env"
)
