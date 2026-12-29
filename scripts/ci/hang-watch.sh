#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# Run a desktop journey command on a Linux CI runner, and when it outlives its
# limit, record what it and the application were doing before ending it:
#
#   scripts/ci/hang-watch.sh <seconds> <folder> <command...>
#
# A journey step that hangs until the job's limit is cancelled with the job:
# its artifacts are never uploaded and GitHub may keep no log at all (#2427).
# This ends the command first, so the step fails on its own and the upload
# after it runs. Into <folder> it writes, before ending the command:
#
#   processes.txt                 every process, as a tree, with what each waits in
#   report.*.json                 the JavaScript stack of every Node process the command
#                                 started (--report-on-signal), the journey runner's included
#   screen.png                    the application's display
#   omnesis-desktop.<pid>.dmp     the application's .NET dump (createdump; read it with dotnet-dump)
#   omnesis-desktop.<pid>.gdb.txt every native thread's backtrace (gdb, installed on demand)
#
# The command's exit status is passed on; a command that was ended exits 124.
set -uo pipefail

if [[ $# -lt 3 || ! $1 =~ ^[1-9][0-9]*$ ]]; then
  echo "usage: $0 <seconds> <folder> <command...>" >&2
  exit 64
fi
limit=$1 folder=$2
shift 2
mkdir -p "$folder"
folder=$(cd "$folder" && pwd)
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

# Node processes started below write their report into the folder on SIGUSR2. Only those carry the
# flag, so only those are sent the signal: to any other Node process SIGUSR2 is fatal.
report_flag="--report-directory=$folder"
export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--report-on-signal $report_flag"

# A process group of its own, so that ending it reaches everything the command started.
setsid "$@" &
child=$!
trap 'kill -TERM -- "-$child" 2>/dev/null' INT TERM

# Processes are found by their executable: Node names its main thread, so `pgrep -x node` misses it.
running() {
  local process exe
  for process in /proc/[0-9]*; do
    exe=$(readlink "$process/exe" 2>/dev/null) || continue
    [[ ${exe##*/} == "$1" ]] && echo "${process#/proc/}"
  done
  return 0
}

# The application leaves the command's group (local.sh starts it with setsid).
applications() { running omnesis-desktop; }

node_reporters() {
  local pid
  for pid in $(running node); do
    tr '\0' '\n' 2>/dev/null <"/proc/$pid/environ" | grep -qF -- "$report_flag" && echo "$pid"
  done
  return 0
}

record() {
  local pid display authority createdump attached=""
  echo "::error::$* is still running after ${limit}s. What it was doing is in $folder; ending it."
  ps -eo pid,ppid,pgid,etime,stat,wchan:32,args --forest >"$folder/processes.txt" 2>&1
  for pid in $(node_reporters); do kill -USR2 "$pid" 2>/dev/null; done
  sleep 5
  for pid in $(applications); do
    display=$(tr '\0' '\n' 2>/dev/null <"/proc/$pid/environ" | sed -n 's/^DISPLAY=//p')
    authority=$(tr '\0' '\n' 2>/dev/null <"/proc/$pid/environ" | sed -n 's/^XAUTHORITY=//p')
    if [[ -n $display ]] && command -v import >/dev/null; then
      DISPLAY=$display XAUTHORITY=$authority timeout 30 import -window root "$folder/screen.png" ||
        echo "The display could not be captured."
    fi
    # The runtime's own dump tool lies beside the runtime the application loaded.
    createdump=$(sed -n 's|^.* \(/.*\)/libcoreclr\.so$|\1/createdump|p' "/proc/$pid/maps" 2>/dev/null | head -n 1)
    if [[ -x $createdump ]]; then
      attached=1
      sudo timeout 60 "$createdump" -f "$folder/omnesis-desktop.%p.dmp" "$pid" ||
        echo "createdump could not dump $pid."
    fi
  done
  if [[ -n $(applications) ]] && ! command -v gdb >/dev/null; then
    APT_ATTEMPTS=1 APT_UPDATE_SECONDS=60 APT_INSTALL_SECONDS=60 "$here/apt-install.sh" gdb >/dev/null ||
      echo "gdb could not be installed; no native backtraces."
  fi
  if command -v gdb >/dev/null; then
    for pid in $(applications); do
      attached=1
      # shellcheck disable=SC2024 # The runner's user writes the file; only gdb needs root to attach.
      sudo timeout 60 gdb -batch -nx -q -p "$pid" -ex 'set pagination off' \
        -ex 'info threads' -ex 'thread apply all bt 40' >"$folder/omnesis-desktop.$pid.gdb.txt" 2>&1 ||
        echo "gdb could not read $pid."
    done
  fi
  # The dumps root wrote must be readable by the upload that follows.
  [[ -z $attached ]] || sudo chown -R "$(id -u):$(id -g)" "$folder" || true
}

deadline=$((SECONDS + limit))
while kill -0 "$child" 2>/dev/null && ((SECONDS < deadline)); do
  sleep 1
done
if kill -0 "$child" 2>/dev/null; then
  record "$@"
  kill -TERM -- "-$child" 2>/dev/null
  for _ in {1..30}; do
    kill -0 "$child" 2>/dev/null || break
    sleep 1
  done
  kill -KILL -- "-$child" 2>/dev/null
  wait "$child"
  exit 124
fi
wait "$child"
