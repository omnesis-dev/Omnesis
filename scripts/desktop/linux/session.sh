#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# Runs a command in a desktop session of its own, on a computer without one: a virtual X display with
# a window manager, a session bus, a panel for tray icons and notifications (panel.py) and an unlocked
# login keyring in a throwaway home folder. OMNESIS_JOURNEYS_PANEL names the panel's socket.
# Its text is in Ubuntu's own font. OMNESIS_SESSION_SCREEN gives the display another size.
#   session.sh <command…>
set -euo pipefail

state=$(mktemp -d)
trap 'rm -rf "$state"' EXIT
# The keyring must be the session's own, never the one of whoever runs this.
export XDG_RUNTIME_DIR="$state/run" XDG_DATA_HOME="$state/data"
mkdir -m 700 "$XDG_RUNTIME_DIR"
mkdir -p -m 700 "$XDG_DATA_HOME/keyrings"
printf '[keyring]\ndisplay-name=Login\nctime=0\nmtime=0\nlock-on-idle=false\nlock-after=false\n' \
  >"$XDG_DATA_HOME/keyrings/login.keyring"
printf login >"$XDG_DATA_HOME/keyrings/default"
chmod 600 "$XDG_DATA_HOME"/keyrings/*

# Without a desktop to ask, the toolkit falls back to whatever plain font it finds.
export XDG_CONFIG_DIRS="$state/config:${XDG_CONFIG_DIRS:-/etc/xdg}"
mkdir -p "$state/config/gtk-4.0"
printf '[Settings]\ngtk-font-name=Ubuntu Sans 11\n' >"$state/config/gtk-4.0/settings.ini"

export OMNESIS_JOURNEYS_PANEL="$state/panel.sock"
export GDK_BACKEND=x11 GSK_RENDERER=cairo LIBGL_ALWAYS_SOFTWARE=1
xvfb-run -a -s "-screen 0 ${OMNESIS_SESSION_SCREEN:-1440x900}x24 -nolisten tcp" \
  dbus-run-session -- bash -c '
    openbox >/dev/null 2>&1 &
    /usr/bin/python3 "$0" "$OMNESIS_JOURNEYS_PANEL" &
    # Programs ask once, as they start, whether the desktop shows tray icons.
    for ((turn = 0; turn < 100; turn++)); do
      [[ -S $OMNESIS_JOURNEYS_PANEL ]] && break
      sleep 0.1
    done
    [[ -S $OMNESIS_JOURNEYS_PANEL ]] || { echo "The tray panel has no socket after ten seconds." >&2; exit 1; }
    "$@"' "$(dirname "${BASH_SOURCE[0]}")/panel.py" "$@"
