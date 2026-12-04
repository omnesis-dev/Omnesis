#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# Run the Gradle wrapper in the current directory for a CI lane, offline when
# the restored Gradle cache is known to be complete, say what Gradle is waiting
# on whenever it goes quiet, and stop it when it stays quiet too long.
#
# Usage: scripts/ci/gradlew.sh <gradle arguments...>
#
# OMNESIS_GRADLE_OFFLINE=true adds --offline. A workflow sets it when its cache
# step restored the exact entry for the current build inputs: the run that
# saved that entry resolved everything the lanes use, so nothing needs the
# network. Online, Gradle checks again before the first task every dependency
# result it cached more than 24 hours ago and may not keep forever (dynamic
# versions, changing modules, missing artifacts), and a slow repository turns
# those checks into many minutes of silence (#1228).
#
# Whenever Gradle has printed nothing for OMNESIS_GRADLE_QUIET_SECONDS (180 by
# default), this prints a warning and the stacks of the Gradle JVMs' threads
# that are on the network or resolving dependencies, and again after each
# further quiet period. Gradle reports repository retries only at info level,
# so without this a stall in resolution shows nothing at all.
#
# Once Gradle has printed nothing for OMNESIS_GRADLE_STALL_SECONDS (900 by
# default), this prints every thread of every Gradle JVM, their open TCP
# connections and the end of the build daemon's log, stops the build and fails
# with status 124, so a hung build names what it was stuck on and fails well
# inside the job's time limit instead of running into it (#1562). The longest
# quiet stretch of a passing lane is about 140 s (a large unit-test task), and
# one repository request that exhausts the retries in gradle.properties is
# silent for at most about 875 s before Gradle fails it with an error.
set -uo pipefail

quiet_limit="${OMNESIS_GRADLE_QUIET_SECONDS:-180}"
stall_limit="${OMNESIS_GRADLE_STALL_SECONDS:-900}"
args=("$@")
if [[ "${OMNESIS_GRADLE_OFFLINE:-}" == true ]]; then
  echo "The Gradle cache is the exact entry for these build inputs: resolving offline."
  args+=(--offline)
fi

work="$(mktemp -d)"
beat="${work}/beat"
stalled="${work}/stalled"
output="${work}/output"
: >"$beat"
mkfifo "$output"
jcmd="${JAVA_HOME:+$JAVA_HOME/bin/}jcmd"

# "<pid> <main class>" for each running Gradle JVM: the launcher and the build
# daemon it forks.
gradle_jvms() {
  local pid main
  "$jcmd" -l 2>/dev/null | while read -r pid main _; do
    [[ "$main" =~ GradleDaemon|GradleWrapperMain|GradleMain ]] && echo "$pid ${main##*.}"
  done
}

# The threads of each Gradle JVM that are resolving dependencies or talking to
# a repository, with the top 20 frames of each: a thread asleep in the retry
# code is waiting out a repository error, one in the HTTP client is waiting on
# a response.
print_gradle_threads() {
  local pid name
  gradle_jvms | while read -r pid name; do
    echo "--- ${name} (pid ${pid}) ---"
    "$jcmd" "$pid" Thread.print 2>&1 | awk '
      BEGIN { RS = ""; shown = 0 }
      /org\.gradle\.api\.internal\.artifacts\.|org\.gradle\.internal\.resource\.transport\.|org\.apache\.http\.|javax\.net\.ssl\./ {
        n = split($0, lines, "\n")
        for (i = 1; i <= n && i <= 22; i++) print lines[i]
        if (n > 22) print "\t..."
        print ""
        shown++
      }
      END { if (shown == 0) print "(no thread resolving dependencies or talking to a repository)" }'
  done
}

# Everything known about a stalled build: every thread of each Gradle JVM (a
# stall outside dependency resolution, such as a wait on a cache lock, shows
# only here), each JVM's TCP connections with the remote address and, on Linux,
# how long ago each last received anything, and the end of the build daemon's
# own log.
print_stall() {
  local pid name log
  gradle_jvms | while read -r pid name; do
    echo "--- ${name} (pid ${pid}): every thread ---"
    "$jcmd" "$pid" Thread.print 2>&1
    echo "--- ${name} (pid ${pid}): open TCP connections ---"
    if command -v ss >/dev/null; then
      ss -tnpi 2>/dev/null | grep -A1 -F "pid=${pid}," | sed 's/[[:space:]]*$//' || echo "(none)"
    elif command -v lsof >/dev/null; then
      lsof -nP -a -p "$pid" -iTCP 2>/dev/null || echo "(none)"
    fi
    for log in "${GRADLE_USER_HOME:-$HOME/.gradle}"/daemon/*/"daemon-${pid}.out.log"; do
      [[ -f "$log" ]] || continue
      echo "--- ${name} (pid ${pid}): the last 60 lines of ${log} ---"
      tail -n 60 "$log"
    done
  done
}

# Polls the time of Gradle's last line, reports each quiet period, and stops
# the build once it has been quiet past the stall limit.
watch_quiet() {
  local gradle="$1" now last quiet warned=0
  while sleep 1; do
    now="$(date +%s)"
    last="$(stat -c %Y "$beat" 2>/dev/null || stat -f %m "$beat")"
    quiet=$((now - last))
    if ((quiet >= stall_limit)); then
      echo "::error::Gradle has printed nothing for ${quiet} s, past the ${stall_limit} s limit. Stopping it. What each Gradle JVM was doing:"
      print_stall
      : >"$stalled"
      kill -TERM "$gradle" 2>/dev/null
      for _ in 1 2 3 4 5 6 7 8 9 10; do
        kill -0 "$gradle" 2>/dev/null || return
        sleep 1
      done
      kill -KILL "$gradle" 2>/dev/null
      return
    fi
    ((last > warned)) && warned="$last"
    if ((now - warned >= quiet_limit)); then
      echo "::warning::Gradle has printed nothing for ${quiet} s. Its threads resolving dependencies or talking to a repository:"
      print_gradle_threads
      warned="$now"
    fi
  done
}

# Relays Gradle's output line by line, marking the time of each line.
(
  while IFS= read -r line || [[ -n "$line" ]]; do
    printf '%s\n' "$line"
    : >"$beat"
  done <"$output"
) &
reader=$!

./gradlew "${args[@]}" >"$output" 2>&1 &
gradle=$!
watch_quiet "$gradle" &
watcher=$!
trap 'kill "$watcher" "$gradle" "$reader" 2>/dev/null; rm -rf "$work"' EXIT

wait "$gradle"
status=$?
if [[ -e "$stalled" ]]; then
  # A process the build left behind can hold the output open; its output no
  # longer matters.
  kill "$reader" 2>/dev/null
  wait "$watcher" 2>/dev/null
  echo "::error::Gradle stopped after printing nothing for ${stall_limit} s. The thread dumps above show what it was waiting on."
  exit 124
fi
wait "$reader"
exit "$status"
