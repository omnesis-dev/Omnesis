#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath
#
# Keep the native stack of any process that crashes on an install lane's
# Docker host: in a container of the installed image, or on the host itself.
#
#   E2E_WORK=<scratch dir> scripts/install-e2e/docker-cores.sh enable <image>
#   E2E_WORK=<scratch dir> scripts/install-e2e/docker-cores.sh report
#
# A gateway killed by SIGSEGV in a container leaves no JavaScript stack, and
# the container has no core size limit to dump under, so the lane could only
# say that it died (#1979). Both commands act through Docker, so they reach
# the kernel that runs the containers: the runner's own on Linux, Colima's VM
# on a Mac.
#
#   enable  installs keep-core.sh on the Docker host as the kernel's core dump
#           handler, which keeps each core with a copy of the files the process
#           had mapped. Then it proves the capture: a node process in <image>
#           kills itself with SIGSEGV and must leave a core and its copy of
#           node. A failed proof is a warning, not a failed lane. <image> must
#           be a Debian image with node that is already on the Docker host; the
#           report step uses it too. OMNESIS_CORE_CANARY=keep leaves the proof's
#           core for the report, to show the whole path working.
#   report  prints each kept core's backtraces with scripts/ci/native-crash-stacks.sh,
#           run as root in a container of that image (gdb is installed there on
#           demand), through redact.mjs. Prints one line when no process crashed.
#
# Runs on a disposable CI machine: it changes the Docker host's kernel core
# pattern. Do not run it on a machine you use.
set -euo pipefail

E2E_WORK="${E2E_WORK:?set E2E_WORK}"
[ -n "${CI:-}" ] || {
  echo "docker-cores.sh changes the Docker host's core pattern; it runs on CI machines only" >&2
  exit 1
}
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CI_SCRIPTS="$HERE/../ci"
# On the Docker host, not on this machine when they differ.
HOST_DIR=/var/tmp/omnesis-native-cores
IMAGE_RECORD="$E2E_WORK/native-cores-image"

# host_sh <script>: run a shell script as root on the Docker host's filesystem,
# mounted at /host, in a throwaway container. Its stdin is this one's.
host_sh() {
  docker run --rm -i --user 0 --privileged --network none -v /:/host --entrypoint sh "$IMAGE" -c "$1"
}

# kept_cores: the names of the cores on the Docker host, one per line.
kept_cores() {
  host_sh "ls /host$HOST_DIR 2>/dev/null | grep '^core\\.' | grep -v '\\.info\$' | grep -v '\\.root\$'" </dev/null || true
}

enable() {
  IMAGE="${1:?usage: docker-cores.sh enable <image>}"
  mkdir -p "$E2E_WORK"
  # /proc/sys is writable in a privileged container, and the core pattern is
  # not namespaced: the setting is the Docker host's.
  if ! host_sh "mkdir -p /host$HOST_DIR && cat >/host$HOST_DIR/keep-core.sh && chmod 0755 /host$HOST_DIR/keep-core.sh &&
    echo '|$HOST_DIR/keep-core.sh $HOST_DIR %P %t %s' >/proc/sys/kernel/core_pattern &&
    echo 4 >/proc/sys/kernel/core_pipe_limit" <"$HERE/keep-core.sh"; then
    echo "::warning::The Docker host's core dump handler could not be installed; a crash in this lane will not be reported with its stack."
    return 0
  fi
  printf '%s\n' "$IMAGE" >"$IMAGE_RECORD"

  # The proof. --init: a container's pid 1 ignores a signal it sends itself.
  # Its core is the one that was not there before; node names its main thread
  # MainThread, and the core is named after the crashing thread.
  local status=0 before canary check
  before="$(kept_cores)"
  docker run --rm --init --network none --entrypoint node "$IMAGE" \
    -e 'process.kill(process.pid, "SIGSEGV")' >/dev/null 2>&1 || status=$?
  canary="$(kept_cores | grep -v -x -F -e "${before:-/}" | tail -n 1 || true)"
  check=""
  if [ -n "$canary" ]; then
    check="$(host_sh "cd /host$HOST_DIR && test -s $canary &&
      test -x \"$canary.root\$(sed -n 's/^executable: //p' $canary.info)\" &&
      du -h --apparent-size $canary | cut -f1" </dev/null || true)"
  fi
  if [ "$status" != 139 ] || [ -z "$check" ]; then
    echo "::warning::A node process made to segfault (exit $status) left no usable core on the Docker host; a crash in this lane will not be reported with its stack."
    return 0
  fi
  echo "Native crashes on this Docker host leave a core with the files each process mapped (proved: a node process made to segfault left ${check})."
  if [ "${OMNESIS_CORE_CANARY:-}" != keep ]; then
    host_sh "rm -rf /host$HOST_DIR/$canary /host$HOST_DIR/$canary.info /host$HOST_DIR/$canary.root" </dev/null
  fi
}

report() {
  if [ ! -s "$IMAGE_RECORD" ]; then
    echo "Native cores were not kept on this Docker host."
    return 0
  fi
  IMAGE="$(cat "$IMAGE_RECORD")"
  if [ -z "$(kept_cores)" ]; then
    echo "No process on this Docker host left a native core dump."
    return 0
  fi
  local scripts container
  scripts="$E2E_WORK/native-cores-scripts"
  rm -rf "$scripts" && mkdir -p "$scripts"
  cp "$CI_SCRIPTS/native-crash-stacks.sh" "$CI_SCRIPTS/native-crash-frames.py" "$scripts/"
  # Root, so gdb can be installed; the network, so apt can fetch it.
  container="$(docker create --user 0 -e NATIVE_CORES=/cores -v "$HOST_DIR:/cores" \
    --entrypoint bash "$IMAGE" /omnesis-ci/native-crash-stacks.sh report)"
  docker cp "$scripts" "$container:/omnesis-ci" >/dev/null
  # Through the lane's redactor, like every other diagnostic it publishes.
  docker start -a "$container" 2>&1 | node "$HERE/redact.mjs" || echo "::warning::the core report container failed"
  docker rm -f "$container" >/dev/null 2>&1 || true
}

case "${1:-}" in
  enable)
    shift
    enable "$@"
    ;;
  report) report ;;
  *)
    echo "usage: docker-cores.sh enable <image> | report" >&2
    exit 2
    ;;
esac
