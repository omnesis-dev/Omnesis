#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# Plays the journeys on this Linux computer's X display, with the GTK application built from this
# checkout. Run it inside a session of its own (xvfb-run, dbus-run-session, a window manager):
#   local.sh <output folder> [journey…]
# The `library` journeys use the library that OMNESIS_GATEWAY_URL, OMNESIS_TOKEN and
# NODE_EXTRA_CA_CERTS name (scripts/dev-instance.sh info prints them) and are skipped without one.
set -euo pipefail

journeys=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
package=$(dirname "$journeys")
root=$(cd "$package/../.." && pwd)

case ${1:-} in
start)
  export OMNESIS_DESKTOP_AUTOMATION="$OMNESIS_JOURNEYS_STATE/automation.sock"
  # Every journey starts on a computer of its own.
  home="$OMNESIS_JOURNEYS_STATE/home"
  rm -rf "$home" "$OMNESIS_DESKTOP_AUTOMATION"
  mkdir -p "$home"
  network=()
  export HOME=$home XDG_CONFIG_HOME=$home/.config XDG_DATA_HOME=$home/.local/share
  export XDG_STATE_HOME=$home/.local/state XDG_CACHE_HOME=$home/.cache
  if [[ $2 == library ]]; then
    interface="exec node --import tsx scripts/preview.ts"
  elif [[ $2 == gallery ]]; then
    interface="exec node --import tsx scripts/gallery.ts"
  else
    unset OMNESIS_GATEWAY_URL OMNESIS_TOKEN
    export OMNESIS_CONFIG_DIR=$home/.config/omnesis
    interface="exec node --import tsx ../cli/src/index.ts desktop ui"
    # It runs the real library, which knows only Omnesis's own services. A network with nothing but
    # this computer in it keeps the journey away from them.
    network=(unshare --user --map-current-user --keep-caps --net
      bash -c 'ip link set lo up && exec "$@"' offline)
    "${network[@]}" true || {
      echo "This system does not let a program have a network of its own (unprivileged user namespaces)." >&2
      exit 1
    }
  fi
  export OMNESIS_DESKTOP_UI
  OMNESIS_DESKTOP_UI=$(node -p 'JSON.stringify(["bash", "-c", process.argv[1]])' \
    "cd '$package' && $interface")
  setsid "${network[@]}" "$root/desktop/src/Omnesis.Desktop.Gtk/bin/automation/Debug/net10.0/omnesis-desktop" \
    >"$OMNESIS_JOURNEYS_STATE/application.log" 2>&1 </dev/null &
  echo $! >"$OMNESIS_JOURNEYS_STATE/pid"
  exit
  ;;
stop)
  # The application leads its own process group, which its interface and library belong to.
  kill -TERM -- "-$(<"$OMNESIS_JOURNEYS_STATE/pid")" 2>/dev/null || true
  cp "$OMNESIS_JOURNEYS_STATE/application.log" "$2/"
  exit
  ;;
esac

output=${1:?Name a folder for the pictures.}
shift
export OMNESIS_JOURNEYS_STATE
OMNESIS_JOURNEYS_STATE=$(mktemp -d)
trap 'rm -rf "$OMNESIS_JOURNEYS_STATE"' EXIT
node -e '
  const [script, state, library] = process.argv.slice(1);
  const start = (kind) => [script, "start", kind];
  process.stdout.write(JSON.stringify({
    name: "this computer",
    automation: `${state}/automation.sock`,
    input: { type: "x" },
    start: { fresh: start("fresh"), gallery: start("gallery"), ...(library && { library: start("library") }) },
    stop: [script, "stop"],
  }));
' "$journeys/local.sh" "$OMNESIS_JOURNEYS_STATE" "${OMNESIS_GATEWAY_URL:-}" \
  >"$OMNESIS_JOURNEYS_STATE/target.json"
node --import tsx "$journeys/run.ts" --target "$OMNESIS_JOURNEYS_STATE/target.json" \
  --output "$output" "$@"
