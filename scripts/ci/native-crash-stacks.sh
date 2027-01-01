#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

# Keep the native stack of any process that crashes in a Linux CI test job.
#
# A spawned gateway that dies by SIGSEGV or SIGABRT inside a native addon
# (SQLite, DuckDB, usearch, ONNX) leaves no JavaScript stack and often no log
# line, so the job alone cannot say which library or thread faulted. Node has no
# handler for those signals; the kernel's core dump is the record that survives.
#
#   enable  write core files under $RUNNER_TEMP/native-cores instead of handing
#           them to the runner image's crash reporter. Core dumps also need the
#           size limit raised in the shell that runs the tests:
#           `ulimit -c unlimited`, inherited by every process it starts.
#   report  print each core's crashing thread and every thread's backtrace
#           with gdb (installed on demand), newest first, then delete the cores.
#           Beside the backtrace, native-crash-frames.py names the faulting
#           access, the instructions at the pc, and the file + offset (or kind
#           of anonymous memory) behind each frame and each likely return
#           address on the stack, since a frame in code V8 generated at run
#           time shows only `?? ()`. Prints nothing more than a line when no
#           process crashed.
#
# A core file is named core.<command>.<pid>.<time>; the E2E harnesses name the
# gateway's pid when it dies during boot, so the two can be matched.
#
# A core from a container (scripts/install-e2e/docker-cores.sh) arrives with
# the files the process had mapped, copied from the container's own root into
# <core>.root/, and what was known about the process in <core>.info. gdb then
# reads the executable and every library from that copy, so the report does
# not depend on which image, or which build of node, is present when it runs.
# NATIVE_CORES names another directory of cores than the job's own.
set -euo pipefail

CORES="${NATIVE_CORES:-${RUNNER_TEMP:?RUNNER_TEMP is not set}/native-cores}"
SUDO=sudo
[ "$(id -u)" != 0 ] || SUDO=""
FRAMES_SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/native-crash-frames.py"
# The newest cores get a full backtrace; any beyond these are only listed.
MAX_REPORTED=3

enable_cores() {
  mkdir -p "$CORES"
  chmod 1777 "$CORES"
  sudo sysctl -q -w "kernel.core_pattern=${CORES}/core.%e.%p.%t"
  echo "Native crashes in this job leave a core file in ${CORES} (hard limit: $(ulimit -H -c))."
}

executable_of() {
  # `file` reads the path the crashed process was started from out of the core;
  # $2 is the copy of the process's root it is found under, if there is one.
  local exe
  exe="$(file -b "$1" | sed -n "s/.*execfn: '\([^']*\)'.*/\1/p")"
  if [[ -n "$exe" && -x "${2:-}$exe" ]]; then
    echo "${2:-}$exe"
  else
    command -v node
  fi
}

report_cores() {
  local cores=()
  if [[ -d "$CORES" ]]; then
    mapfile -t cores < <(find "$CORES" -maxdepth 1 -type f -name 'core.*' ! -name '*.info' -printf '%T@ %p\n' | sort -rn | cut -d' ' -f2-)
  fi
  if [[ ${#cores[@]} -eq 0 ]]; then
    echo "No process in this job left a native core dump."
    return 0
  fi
  echo "::warning::${#cores[@]} process(es) in this job crashed natively; their stacks follow."
  if ! command -v gdb >/dev/null || ! command -v file >/dev/null; then
    timeout 300 $SUDO apt-get update -q >/dev/null 2>&1 || true
    timeout 300 $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends gdb file >/dev/null 2>&1 ||
      echo "::warning::gdb could not be installed; listing the core files only."
  fi
  local index=0 core exe root sysroot
  for core in "${cores[@]}"; do
    index=$((index + 1))
    root="" sysroot=()
    if [[ -d "$core.root" ]]; then
      root="$core.root"
      sysroot=(-iex "set sysroot $root")
    fi
    echo "::group::Native crash ${index} of ${#cores[@]}: $(basename "$core") ($(du -h --apparent-size "$core" | cut -f1))"
    [[ ! -f "$core.info" ]] || cat "$core.info"
    file -b "$core" || true
    if [[ $index -le $MAX_REPORTED ]] && command -v gdb >/dev/null; then
      exe="$(executable_of "$core" "$root")"
      echo "Executable: ${exe}"
      timeout 300 gdb -batch -nx -q "${sysroot[@]}" \
        -ex 'set pagination off' \
        -ex 'echo \n--- crashing thread ---\n' -ex 'bt 60' \
        -x "$FRAMES_SCRIPT" \
        -ex 'echo \n--- threads ---\n' -ex 'info threads' \
        -ex 'echo \n--- every thread ---\n' -ex 'thread apply all bt 30' \
        "$exe" "$core" 2>&1 || echo "gdb could not read ${core}"
    fi
    echo "::endgroup::"
    rm -rf "$core" "$core.root" "$core.info"
  done
}

case "${1:-}" in
  enable) enable_cores ;;
  report) report_cores ;;
  *)
    echo "usage: $0 enable|report" >&2
    exit 2
    ;;
esac
