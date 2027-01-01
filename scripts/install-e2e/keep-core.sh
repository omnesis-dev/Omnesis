#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath
#
# The kernel's core dump handler on a CI Docker host, installed by
# docker-cores.sh as
#
#   kernel.core_pattern = |<this file> <dir> %P %t %s
#
# It runs as root in the host's initial namespaces while the kernel streams the
# core of a crashed process on stdin, whether that process ran in a container
# or on the host. docker-cores.sh also sets kernel.core_pipe_limit, so the
# process's /proc entry stays until this exits. It writes, under <dir>:
#
#   core.<command>.<pid>.<time>        the core
#   core.<command>.<pid>.<time>.info   signal, command line, executable, cgroup
#   core.<command>.<pid>.<time>.root/  every file the process had mapped, read
#                                      through its own root: the executable and
#                                      each library and native addon, from the
#                                      container's image when it ran in one
#
# With that copy, gdb can read the core anywhere, whichever image is present.
# A dump through a pipe ignores the process's core size limit, so a daemon
# started with a limit of 0 (a container's default, a systemd service) still
# leaves one.
set -u

dir="$1" pid="$2" time="$3" sig="$4"
umask 022
mkdir -p "$dir"
command_name="$(tr -d '\n' <"/proc/$pid/comm" | tr -c 'A-Za-z0-9_.-' '_')"
core="$dir/core.${command_name:-unknown}.$pid.$time"
{
  echo "signal: $sig"
  echo "command: $(tr '\0' ' ' <"/proc/$pid/cmdline")"
  echo "executable: $(readlink "/proc/$pid/exe")"
  echo "cgroup: $(tr '\n' ' ' <"/proc/$pid/cgroup")"
} >"$core.info" 2>/dev/null
# Lines with a sixth field that is an absolute path and nothing after it: a
# mapped file that still exists (a deleted one is followed by "(deleted)").
awk '$6 ~ /^\// && NF == 6 { print $6 }' "/proc/$pid/maps" 2>/dev/null | sort -u |
  while IFS= read -r file; do
    mkdir -p "$core.root${file%/*}" && cp "/proc/$pid/root$file" "$core.root$file" 2>/dev/null || true
  done
# The loader names libraries by links (/lib -> usr/lib on a merged-/usr
# system, libstdc++.so.6 -> libstdc++.so.6.0.33), the mappings by the files
# they reach: keep the root's links and those beside each mapped file.
for link in "/proc/$pid/root"/*; do
  [ ! -L "$link" ] || cp -P "$link" "$core.root/" 2>/dev/null || true
done
find "$core.root" -mindepth 1 -type d 2>/dev/null | while IFS= read -r kept; do
  find "/proc/$pid/root${kept#"$core.root"}" -maxdepth 1 -type l -exec cp -P {} "$kept/" \; 2>/dev/null || true
done
# Sparse: the pipe carries every page the core skips as zeros.
dd of="$core" bs=1M iflag=fullblock conv=sparse status=none
