#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath
"""Run one owned child session; drain the whole group before restoring tools.

usage: macos-variants-command.py [--phase NAME] [--deadline SECONDS] [--report-fd FD] [--] COMMAND...

A command still running at its deadline is stopped and the exit status is 124.
Before a command is stopped, for its deadline or because this supervisor was
interrupted, its processes are listed on the report descriptor.
"""
import os
import re
import signal
import subprocess
import sys
import time

DEADLINE_STATUS = 124
def T(*a):
    with open(os.environ['E2E_WORK']+'/trace','a') as f: f.write(time.strftime('%T ',time.gmtime())+'py '+' '.join(map(str,a))+'\n')
# A cancelled GitHub job gets SIGINT, SIGTERM 7.5 s later, and is killed 2.5 s
# after that. Retirement must leave the caller time to write its result.
INTERRUPTED_GRACE_SECONDS = 3

SCRIPT = re.compile(r'[A-Za-z0-9@._/+-]+\.(?:[cm]?[jt]s|py|sh)')
PROGRAM = re.compile(r'[A-Za-z0-9._+-]{1,64}')
SUBCOMMANDS = frozenset((
    'ci', 'run', 'install', 'rebuild', 'config', 'view', 'build', 'fetch', 'clone', 'checkout', 'index-pack',
    'compile', 'link', 'update', 'upgrade', 'list', 'gateway', 'collector', 'serve', 'sources', 'add', 'sync',
    'quarantine', 'restore', 'heartbeat-loop'))


def describe(arguments):
    """Name a process without its arguments, which can carry credentials: the
    program, the script an interpreter runs, and known subcommands only."""
    words = arguments.split()
    if not words:
        return '?'
    program = words[0].rsplit('/', 1)[-1]
    shown = [program if PROGRAM.fullmatch(program) else '?']
    rest = words[1:]
    for index, word in enumerate(rest):
        if SCRIPT.fullmatch(word):
            shown.append('/'.join([part for part in word.split('/') if part][-4:]))
            rest = rest[index + 1:]
            break
    for word in rest[:2]:
        if word not in SUBCOMMANDS:
            break
        shown.append(word)
    return ' '.join(shown)


def process_table():
    output = subprocess.check_output(
        ['ps', '-axww', '-o', 'pid=,ppid=,pgid=,stat=,etime=,time=,args='],
        text=True, errors='replace', timeout=5)
    rows = {}
    for line in output.splitlines():
        parts = line.split(None, 6)
        if len(parts) >= 6 and all(part.isdigit() for part in parts[:3]):
            rows[int(parts[0])] = {
                'parent': int(parts[1]), 'group': int(parts[2]), 'stat': parts[3],
                'elapsed': parts[4], 'cpu': parts[5], 'command': describe(parts[6] if len(parts) > 6 else '')}
    return rows


def owned_processes(root):
    """(pid, depth, row) for the command's descendants, parents first, then
    members of its group whose parent has already exited."""
    rows = process_table()
    children = {}
    for pid, row in rows.items():
        children.setdefault(row['parent'], []).append(pid)
    found = []
    seen = set()

    def visit(pid, depth):
        if pid in seen or pid not in rows:
            return
        seen.add(pid)
        found.append((pid, depth, rows[pid]))
        for child in sorted(children.get(pid, ())):
            visit(child, depth + 1)
    visit(root, 0)
    for pid in sorted(rows):
        if rows[pid]['group'] == root:
            visit(pid, 0)
    return found


def report(descriptor, phase, reason, processes):
    lines = [f'[install-e2e] phase {phase} {reason}; its processes (pid ppid pgid stat elapsed cpu command):']
    for pid, depth, row in processes[:200]:
        lines.append(f"[install-e2e]   {pid} {row['parent']} {row['group']} {row['stat']} {row['elapsed']}"
                     f" {row['cpu']} {'  ' * depth}{row['command']}")
    try:
        os.write(descriptor, ('\n'.join(lines) + '\n').encode())
    except OSError as e:
        T('report',repr(e))


def group_running(group):
    # ps is portable across the Linux controls and actual hosted Macs. Ignore
    # zombies, which cannot execute or retain a tool file open for mutation.
    output = subprocess.check_output(['ps', '-axo', 'pgid=,stat='], text=True, timeout=5)
    return any(int(parts[0]) == group and not parts[1].startswith('Z')
               for line in output.splitlines() if len(parts := line.split()) == 2)


def signal_group(group, sig):
    try:
        os.killpg(group, sig)
    except ProcessLookupError:
        pass


def retire(child, grace_seconds):
    # The runtime helper owns two separate daemon sessions. Its TERM cleanup
    # needs up to 2 * (30s grace + 15s forced exit), so production grants 110s.
    signal_group(child.pid, signal.SIGTERM)
    deadline = time.monotonic() + grace_seconds
    while True:
        child.poll()
        if not group_running(child.pid):
            break
        if time.monotonic() >= deadline:
            signal_group(child.pid, signal.SIGKILL)
            forced_deadline = time.monotonic() + 10
            while group_running(child.pid):
                child.poll()
                if time.monotonic() >= forced_deadline:
                    raise RuntimeError('owned command group survived forced retirement')
                time.sleep(0.05)
            break
        time.sleep(0.05)
    child.wait(timeout=5)


def kill_survivors(processes):
    """Kill descendants that led or joined a group of their own, which the
    command's group signals never reach."""
    rows = process_table()
    for pid, _, row in processes:
        if pid in rows and rows[pid]['group'] == row['group']:
            try:
                os.kill(pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass


def supervise(argv, grace_seconds=110, deadline_seconds=None, phase='command', report_fd=None):
    child = None
    stopped = None
    processes = []
    try:
        child = subprocess.Popen(argv, start_new_session=True)
        return child.wait(timeout=deadline_seconds)
    except subprocess.TimeoutExpired:
        stopped = 'reached its deadline'
        return DEADLINE_STATUS
    except InterruptedError:
        stopped = 'was interrupted'
        grace_seconds = min(grace_seconds, INTERRUPTED_GRACE_SECONDS)
        raise
    finally:
        # A second signal must not abandon a retirement under way.
        if stopped and __name__ == '__main__':
            signal.signal(signal.SIGTERM, signal.SIG_IGN)
            signal.signal(signal.SIGINT, signal.SIG_IGN)
        if child is not None:
            if stopped:
                T('stopped',stopped)
                try:
                    processes = owned_processes(child.pid)
                except (OSError, subprocess.SubprocessError) as e:
                    T('table',repr(e))
                T('listed',len(processes))
                if report_fd is not None:
                    report(report_fd, phase, stopped, processes)
                T('reported')
            try:
                retire(child, grace_seconds)
                if stopped: T('retired')
            finally:
                if processes:
                    kill_survivors(processes)


def main(arguments):
    options = {'--phase': 'command', '--deadline': None, '--report-fd': None}
    while arguments and arguments[0] in options:
        options[arguments[0]] = arguments[1]
        arguments = arguments[2:]
    if arguments and arguments[0] == '--':
        arguments = arguments[1:]
    deadline, descriptor = options['--deadline'], options['--report-fd']
    try:
        return supervise(arguments, deadline_seconds=None if deadline is None else float(deadline),
                         phase=options['--phase'], report_fd=None if descriptor is None else int(descriptor))
    except InterruptedError:
        T('returning')
        return 143


if __name__ == '__main__':
    def interrupted(*_):
        raise InterruptedError('owned command interrupted')
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    sys.exit(main(sys.argv[1:]))
