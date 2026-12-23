// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The members of a POSIX process group, with their scheduler state.
 *
 * A zombie keeps its pid and process-group id until its parent reaps it, so a
 * group whose members were all killed still exists until a parent gets round
 * to `waitpid` — the test runner's own event loop for a leader it spawned, init
 * or a subreaper for an orphan. `kill(-pgid, 0)` cannot tell such a group from a
 * running one: Linux succeeds, and macOS fails with EPERM, as it does for a
 * running member owned by another user. Reading the members' states tells those
 * dead-but-unreaped members from one that is still running, and names the
 * survivors when one really is.
 */

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

export interface ProcessGroupMember {
  pid: number;
  ppid: number;
  /** The kernel's one-letter state: R, S, D, T, Z, X, … (`ps` may append flags). */
  state: string;
  command: string;
  /** With `detail`: the command line, shortened (the name alone is often `MainThread`). */
  args?: string;
  /** With `detail`, Linux only: the kernel function the process is blocked in. */
  wchan?: string;
  /**
   * The kernel has started tearing the process down (Linux `PF_EXITING` in the
   * `stat` flags, the BSD `ps` state flag `E`). An exiting process can still
   * block on I/O while it closes its files and frees its memory.
   */
  exiting?: boolean;
  /** Linux only: SIGKILL is pending for the process and not yet acted on. */
  killPending?: boolean;
}

/** Whether a member has finished running and only waits to be reaped. */
export function memberIsDead(member: ProcessGroupMember): boolean {
  return member.state.startsWith("Z") || member.state.startsWith("X");
}

/**
 * Whether a member is blocked in the kernel in uninterruptible sleep, usually
 * waiting for disk I/O: Linux and the BSDs report `D`, macOS `U`. Such a process
 * acts on a pending SIGKILL only once the kernel call it is blocked in returns.
 */
export function memberInUninterruptibleSleep(member: ProcessGroupMember): boolean {
  return member.state.startsWith("D") || member.state.startsWith("U");
}

/**
 * Whether a member of a group that was just sent SIGKILL is still on its way
 * out: blocked in uninterruptible sleep, which holds a pending SIGKILL until
 * the blocked call returns, or already carrying the kill (pending or exiting).
 * Such a member alternates between running and disk sleep while its exit path
 * writes back and closes files, so its state letter alone says nothing about
 * whether the kill has reached it.
 */
export function memberStillActingOnKill(member: ProcessGroupMember): boolean {
  return (
    memberInUninterruptibleSleep(member) || member.exiting === true || member.killPending === true
  );
}

/** Linux `PF_EXITING`: set on a task once it has entered `do_exit`. */
const PF_EXITING = 0x4;

/** Linux signal masks put signal `n` at bit `n - 1`; SIGKILL is 9. */
const SIGKILL_MASK = 1n << 8n;

/**
 * Whether a Linux `/proc/<pid>/status` text shows SIGKILL pending, for the
 * thread (`SigPnd`) or the whole process (`ShdPnd`).
 */
export function statusShowsKillPending(status: string): boolean {
  return [...status.matchAll(/^(?:SigPnd|ShdPnd):\s*([0-9a-f]+)\s*$/gim)].some(
    (match) => (BigInt(`0x${match[1]}`) & SIGKILL_MASK) !== 0n,
  );
}

function shorten(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  return trimmed.length > 160 ? `${trimmed.slice(0, 157)}...` : trimmed;
}

function readOptional(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined; // gone, or a zombie with nothing left to read
  }
}

/** Linux: every `/proc/<pid>/stat` whose process-group field is `pgid`. */
function linuxGroupMembers(pgid: number, detail: boolean): ProcessGroupMember[] {
  const members: ProcessGroupMember[] = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    const stat = readOptional(`/proc/${entry}/stat`);
    if (stat === undefined) continue; // exited and was reaped while we listed /proc
    // `pid (comm) state ppid pgrp …` — comm may itself contain ") ".
    const open = stat.indexOf("(");
    const close = stat.lastIndexOf(")");
    const [state, ppid, pgrp, , , , flags] = stat.slice(close + 2).split(" ");
    if (Number(pgrp) !== pgid) continue;
    const member: ProcessGroupMember = {
      pid: Number(entry),
      ppid: Number(ppid),
      state: state ?? "?",
      command: stat.slice(open + 1, close),
    };
    if (!memberIsDead(member)) {
      if ((Number(flags) & PF_EXITING) !== 0) member.exiting = true;
      const status = readOptional(`/proc/${entry}/status`);
      if (status !== undefined && statusShowsKillPending(status)) member.killPending = true;
    }
    if (detail) {
      const args = shorten(readOptional(`/proc/${entry}/cmdline`)?.replaceAll("\0", " ") ?? "");
      const wchan = readOptional(`/proc/${entry}/wchan`)?.trim();
      if (args) member.args = args;
      if (wchan && wchan !== "0") member.wchan = wchan;
    }
    members.push(member);
  }
  return members;
}

/** macOS and other BSDs: `ps` over every process, filtered by group id. */
function psGroupMembers(pgid: number, detail: boolean): ProcessGroupMember[] {
  const out = execFileSync("ps", ["-A", "-o", "pid=,ppid=,pgid=,stat=,args="], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 5_000,
  });
  const members: ProcessGroupMember[] = [];
  for (const line of out.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(line);
    if (!match || Number(match[3]) !== pgid) continue;
    const args = shorten(match[5]!);
    const state = match[4]!;
    members.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      state,
      command: args?.split(" ")[0] ?? "?",
      ...(detail && args ? { args } : {}),
      // BSD `ps` appends `E` to the state of a process that is trying to exit.
      ...(state.slice(1).includes("E") ? { exiting: true } : {}),
    });
  }
  return members;
}

/**
 * The members of process group `pgid`, or `null` when they cannot be listed
 * (Windows, no `/proc`, or `ps` failed). Callers must treat `null` as
 * "unknown", never as "empty". `detail` adds each member's command line and,
 * on Linux, where it is blocked — for diagnostics, not for polling.
 */
export function processGroupMembers(
  pgid: number,
  opts: { detail?: boolean } = {},
): ProcessGroupMember[] | null {
  if (process.platform === "win32") return null;
  const detail = opts.detail ?? false;
  try {
    return process.platform === "linux"
      ? linuxGroupMembers(pgid, detail)
      : psGroupMembers(pgid, detail);
  } catch {
    return null;
  }
}

/** One entry per member, for an error that has to say who survived and why. */
export function describeGroupMembers(members: readonly ProcessGroupMember[]): string {
  return members
    .map(
      (m) =>
        `pid ${m.pid} (${m.command}) state ${m.state} ppid ${m.ppid}` +
        `${m.exiting ? " exiting" : ""}${m.killPending ? " SIGKILL pending" : ""}` +
        `${m.wchan ? ` wchan ${m.wchan}` : ""}${m.args ? ` [${m.args}]` : ""}`,
    )
    .join("; ");
}
