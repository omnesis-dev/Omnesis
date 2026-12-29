#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# Plays the journeys on this Linux computer's X display, with the GTK application built from this
# checkout. Run it inside a session of its own (xvfb-run, dbus-run-session, a window manager):
#   local.sh <output folder> [journey…]
# The `library` journeys use the library that OMNESIS_GATEWAY_URL, OMNESIS_TOKEN and
# NODE_EXTRA_CA_CERTS name (scripts/dev-instance.sh info prints them) and are skipped without one.
# The `pictures` journeys use the one that scripts/picture-gateway.sh started in the folder
# OMNESIS_PICTURES names, and are skipped without it.
# The journeys that use the desktop around the window need the panel of scripts/desktop/linux/session.sh.
# The `account` journeys are skipped outside scripts/desktop/linux/own-network.sh.
set -euo pipefail

journeys=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
package=$(dirname "$journeys")
root=$(cd "$package/../.." && pwd)

# Everything that runs in a home this script made. A library started without systemd leads a group of
# its own, so that it outlives the application; its home is what still tells it apart.
home_processes() {
  grep -lzs "^HOME=$OMNESIS_JOURNEYS_STATE/home\\." /proc/[0-9]*/environ | cut -d/ -f3 || true
}

# The application leads its own group, including its interface. The launcher has exited, so we
# cannot use wait. Allow everything to flush logs before copying them.
stop_application() {
  local pid signal i left
  [[ -f $OMNESIS_JOURNEYS_STATE/pid ]] || return 0
  pid=$(<"$OMNESIS_JOURNEYS_STATE/pid")
  [[ $pid =~ ^[1-9][0-9]+$ && $pid != 1 ]] || return 1
  for signal in TERM KILL; do
    left=$(home_processes)
    # shellcheck disable=SC2086 # One argument for each process.
    kill "-$signal" -- "-$pid" $left 2>/dev/null || true
    for ((i = 0; i < 200; i++)); do
      if ! kill -0 -- "-$pid" 2>/dev/null && [[ -z $(home_processes) ]]; then
        rm -f "$OMNESIS_JOURNEYS_STATE/pid"
        return 0
      fi
      sleep 0.05
    done
  done
  echo "The desktop application or its library did not stop." >&2
  return 1
}

# What is left behind is a temporary folder: it never changes whether the journeys passed.
remove_state() {
  local i
  for ((i = 0; i < 20; i++)); do
    rm -rf "$OMNESIS_JOURNEYS_STATE" 2>/dev/null && return 0
    sleep 0.1
  done
  echo "Left $OMNESIS_JOURNEYS_STATE behind: something still writes to it." >&2
}

# The browser of a journey's owner is not on this display: what the application opens is written down.
add_browser() {
  mkdir -p "$XDG_DATA_HOME/applications" "$XDG_CONFIG_HOME"
  printf '#!/bin/sh\nprintf "%%s\\n" "$1" >>"%s"\n' "$JOURNEYS_PAGES" >"$HOME/browser"
  chmod +x "$HOME/browser"
  printf '[Desktop Entry]\nType=Application\nName=Browser\nExec=%s %%u\nMimeType=x-scheme-handler/http;x-scheme-handler/https;\n' \
    "$HOME/browser" >"$XDG_DATA_HOME/applications/browser.desktop"
  printf '[Default Applications]\nx-scheme-handler/http=browser.desktop\nx-scheme-handler/https=browser.desktop\n' \
    >"$XDG_CONFIG_HOME/mimeapps.list"
}

# Where the running application writes its output. A run puts it in the output folder, so that a
# journey that never stops still leaves the log of the application it was driving.
running() {
  echo "${OMNESIS_JOURNEYS_RUNNING:-$OMNESIS_JOURNEYS_STATE}"
}

# A journey that did not stop also leaves what the library it started wrote.
keep_running_logs() {
  local home
  [[ -f $OMNESIS_JOURNEYS_STATE/pid && -f $OMNESIS_JOURNEYS_STATE/home ]] || return 0
  home=$(<"$OMNESIS_JOURNEYS_STATE/home")
  cp "$home"/.local/state/omnesis-desktop/logs/*.log "$(running)/" 2>/dev/null || true
}

case ${1:-} in
start)
  stop_application
  export OMNESIS_DESKTOP_AUTOMATION="$OMNESIS_JOURNEYS_STATE/automation.sock"
  # Never delete or reuse a home while a previous journey may still be writing to it.
  home=$(mktemp -d "$OMNESIS_JOURNEYS_STATE/home.XXXXXXXX")
  echo "$home" >"$OMNESIS_JOURNEYS_STATE/home"
  rm -f "$OMNESIS_DESKTOP_AUTOMATION"
  network=()
  export HOME=$home XDG_CONFIG_HOME=$home/.config XDG_DATA_HOME=$home/.local/share
  export XDG_STATE_HOME=$home/.local/state XDG_CACHE_HOME=$home/.cache
  if [[ $2 == pictures ]]; then
    # shellcheck disable=SC1091
    source "$OMNESIS_PICTURES/env"
  fi
  if [[ $2 == library || $2 == pictures ]]; then
    interface="exec node --import tsx scripts/preview.ts"
  elif [[ $2 == gallery ]]; then
    interface="exec node --import tsx scripts/gallery.ts"
  elif [[ $2 == scenes ]]; then
    interface="exec node --import tsx scenes/player.ts"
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
    if [[ $2 == account ]]; then
      # What surrounds it is already on a network of its own, which it joins under a name of its own.
      # It may do no more than any program of its user, whom a folder can keep out.
      interface="exec node --import tsx ../../scripts/desktop/roles-interface.mts desktop ui"
      network=(unshare --uts bash -c 'hostname study-computer && exec setpriv --inh-caps=-all --ambient-caps=-all -- "$@"' named)
      # The display knows its programs by the computer's name, unless told that any will do.
      cookie=$(xauth nlist "$DISPLAY")
      sed 's/^..../ffff/' <<<"$cookie" | xauth nmerge -
      add_browser
    fi
  fi
  export OMNESIS_DESKTOP_UI
  OMNESIS_DESKTOP_UI=$(node -p 'JSON.stringify(["bash", "-c", process.argv[1]])' \
    "cd '$package' && $interface")
  setsid "${network[@]}" "$root/desktop/src/Omnesis.Desktop.Gtk/bin/automation/Debug/net10.0/omnesis-desktop" \
    >"$(running)/application.log" 2>&1 </dev/null &
  echo $! >"$OMNESIS_JOURNEYS_STATE/pid"
  exit
  ;;
shortcut)
  # As the launcher runs an entry of the application's menu.
  command=$(sed -n "/^\[Desktop Action $2\]/,/^\[/s/^Exec=//p" \
    "$root/desktop/packaging/linux/dev.omnesis.Omnesis.desktop")
  [[ -n $command ]] || { echo "The application has no shortcut named $2." >&2; exit 1; }
  # shellcheck disable=SC2086 # A command with its arguments.
  exec $command
  ;;
stop)
  stop_application
  mv "$(running)/application.log" "$2/"
  # What the library and the collector it started wrote, of the journey that just ended.
  home=$(<"$OMNESIS_JOURNEYS_STATE/home")
  cp "$home"/.local/state/omnesis-desktop/logs/*.log "$2/" 2>/dev/null || true
  exit
  ;;
esac

output=${1:?Name a folder for the pictures.}
shift
export OMNESIS_JOURNEYS_STATE OMNESIS_SCENES_PORT=${OMNESIS_SCENES_PORT:-17811}
OMNESIS_JOURNEYS_STATE=$(mktemp -d)
export OMNESIS_JOURNEYS_RUNNING=$output/running
mkdir -p "$OMNESIS_JOURNEYS_RUNNING"
# Once every journey stopped, nothing is left running and the folder is empty.
trap 'keep_running_logs; stop_application; rmdir "$OMNESIS_JOURNEYS_RUNNING" 2>/dev/null; remove_state' EXIT
node -e '
  const [script, state, library, pictures, scenes, elsewhere, panel] = process.argv.slice(1);
  const start = (kind) => [script, "start", kind];
  process.stdout.write(JSON.stringify({
    name: "this computer",
    automation: `${state}/automation.sock`,
    input: { type: "x" },
    ...(panel && { desk: { type: "panel", socket: panel } }),
    shortcut: [script, "shortcut"],
    start: { fresh: start("fresh"), gallery: start("gallery"), ...(library && { library: start("library") }), ...(pictures && { pictures: start("pictures") }), ...(scenes && { scenes: start("scenes") }), ...(elsewhere && { account: start("account") }) },
    ...(elsewhere && { elsewhere }),
    stop: [script, "stop"],
  }));
' "$journeys/local.sh" "$OMNESIS_JOURNEYS_STATE" "${OMNESIS_GATEWAY_URL:-}" "${OMNESIS_PICTURES:-}" \
  "${OMNESIS_SCENES:-}" \
  "${OMNESIS_JOURNEYS_TRUST:+$root/scripts/desktop/roles-world.mts}" "${OMNESIS_JOURNEYS_PANEL:-}" \
  >"$OMNESIS_JOURNEYS_STATE/target.json"
node --import tsx "$journeys/run.ts" --target "$OMNESIS_JOURNEYS_STATE/target.json" \
  --output "$output" "$@"
