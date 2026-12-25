// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Orphan reaper for E2E-harness subprocesses.
 *
 * The harnesses spawn the gateway with `detached: true` so they can kill the
 * whole gateway subprocess tree with a single process-group signal
 * (`process.kill(-pid)`). That cleanup runs in the harness's `stop()`. But if
 * the test runner is terminated *before* `stop()` runs — e.g. `timeout`
 * wrapping `npm run test:e2e` sends SIGTERM to the runner, or the developer
 * hits Ctrl-C — the detached gateway has no one to kill it and **leaks**: it
 * keeps running (and holding ~1 GB + its DB) forever.
 *
 * This module installs process-level handlers (once per process) that reap
 * every still-registered process group when the runner exits or is signalled.
 * Node does NOT run `exit` handlers when the process dies from an unhandled
 * fatal signal, so the SIGTERM/SIGINT/SIGHUP handlers are load-bearing — the
 * `exit` handler alone would miss the `timeout` case the leak came from.
 */

import {
  requestChildShutdown,
  WindowsProcessTree,
  ownedProcessCleanupReceipt,
} from "@omnesis/core";
import { waitForWindowsTreeExit } from "./windows-tree-drain.js";
import { getOwnedE2EProcess, type OwnedE2EProcess } from "./e2e-owned-process.js";
import {
  describeGroupMembers,
  memberIsDead,
  memberStillActingOnKill,
  processGroupMembers,
} from "./process-group-members.js";
import type { ChildProcess } from "node:child_process";

/** Process-group leader PIDs of detached children still expected to be alive. */
const liveGroups = new Set<number>();
const windowsGroups = new Map<
  number,
  { proc: ChildProcess; tree: WindowsProcessTree; timer?: NodeJS.Timeout }
>();
const ownedJobs = new Set<OwnedE2EProcess>();
let installed = false;

/** Best-effort: SIGKILL every registered process group, then forget them. */
function reapAll(): void {
  // Parent death is also fenced by the kernel Job. An exit handler cannot
  // claim an async join; retain records until their real proof resolves.
  for (const record of ownedJobs) record.cancel();
  for (const pid of liveGroups) {
    try {
      if (process.platform === "win32") {
        windowsGroups.get(pid)?.tree.killSync();
        continue;
      }
      // Negative pid → signal the whole process group (the detached tree).
      process.kill(-pid, "SIGKILL");
    } catch {
      /* group already gone */
    }
  }
  liveGroups.clear();
  for (const { timer } of windowsGroups.values()) clearTimeout(timer);
  windowsGroups.clear();
}

function installHandlers(): void {
  if (installed) return;
  installed = true;

  // Synchronous final sweep for normal exit / process.exit().
  process.on("exit", reapAll);

  // Fatal signals: reap, then re-raise with our handler removed so the
  // default action (or any other handler, e.g. vitest's) still terminates
  // the runner. Without this, a handled signal would leave the process
  // running and the reap pointless.
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    const handler = (): void => {
      reapAll();
      process.removeListener(sig, handler);
      process.kill(process.pid, sig);
    };
    process.on(sig, handler);
  }
}

/**
 * Track a detached child's process group so it is reaped if the runner dies
 * before the harness kills it. Auto-untracks only when the leader's exit
 * leaves no surviving member of the process group.
 */
export function registerSubprocessGroup(proc: ChildProcess): Promise<void> {
  installHandlers();
  const owned = getOwnedE2EProcess(proc);
  if (owned) {
    ownedJobs.add(owned);
    void owned.joined.then(
      () => ownedJobs.delete(owned),
      () => {},
    );
    return owned.ready;
  }
  const pid = proc.pid;
  if (typeof pid !== "number") return Promise.resolve();
  liveGroups.add(pid);
  proc.once("exit", () => reapAfterLeaderExit(proc, pid));
  if (process.platform === "win32") {
    const record = {
      proc,
      tree: new WindowsProcessTree(pid, {
        rootIsAlive: () => proc.exitCode === null && proc.signalCode === null,
      }),
      timer: undefined as NodeJS.Timeout | undefined,
    };
    windowsGroups.set(pid, record);
    const watch = (): void => {
      if (windowsGroups.get(pid) !== record) return;
      record.timer = setTimeout(() => {
        const work =
          proc.exitCode !== null || proc.signalCode !== null
            ? record.tree.kill()
            : record.tree.refresh();
        void work
          .then(() => {
            if (!record.tree.alive && (proc.exitCode !== null || proc.signalCode !== null))
              unregisterSubprocessGroup(proc);
          })
          .catch(() => {})
          .finally(watch);
      }, 500);
      record.timer.unref();
    };
    const ready = record.tree.refresh();
    // Callers that await registration receive failures. An ignored registration
    // still retains ownership, and teardown retries the snapshot before acting.
    void ready.catch(() => {}).finally(watch);
    return ready;
  }
  return Promise.resolve();
}

/** Stop tracking a group the harness has already killed (idempotent). */
export function unregisterSubprocessGroup(proc: ChildProcess): void {
  const owned = getOwnedE2EProcess(proc);
  if (owned) {
    if (owned.joinConfirmed) ownedJobs.delete(owned);
    return;
  }
  if (typeof proc.pid !== "number") return;
  const record = windowsGroups.get(proc.pid);
  if (record && record.proc !== proc) return;
  if (record) {
    clearTimeout(record.timer);
    windowsGroups.delete(proc.pid);
  }
  liveGroups.delete(proc.pid);
}

/** Signal a detached child's whole tree, falling back to the group leader alone. */
function signalGroup(proc: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (typeof proc.pid === "number") {
      // Negative pid → the whole detached gateway subprocess tree.
      process.kill(-proc.pid, signal);
    } else {
      proc.kill(signal);
    }
  } catch {
    try {
      proc.kill(signal);
    } catch {
      /* already gone */
    }
  }
}

/**
 * What `kill(-pgid, 0)` says about the detached process group: `absent` when no
 * process carries its id, `signalable` when at least one member could be
 * signalled, `refused` (EPERM) when the group exists but no member could be.
 *
 * `refused` does not say whether anything is running. macOS answers EPERM for a
 * group whose members are all zombies, because its process-group signalling
 * skips zombies, while Linux signals a zombie and succeeds. Every platform also
 * answers EPERM when the only members it finds belong to another user, and
 * those may well be running.
 */
type GroupProbe = "absent" | "signalable" | "refused";

function probeSubprocessGroup(proc: ChildProcess): GroupProbe {
  if (process.platform === "win32" || typeof proc.pid !== "number") {
    return proc.exitCode === null && proc.signalCode === null ? "signalable" : "absent";
  }
  try {
    process.kill(-proc.pid, 0);
    return "signalable";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM" ? "refused" : "absent";
  }
}

/** Whether the detached process group still exists — including dead members not yet reaped. */
function subprocessGroupExists(proc: ChildProcess): boolean {
  return probeSubprocessGroup(proc) !== "absent";
}

/**
 * Whether any member of the detached process group is still running.
 *
 * The probe alone cannot tell: on Linux `kill(-pgid, 0)` also succeeds while
 * every member is a zombie that its parent has not reaped yet, and on macOS it
 * fails with EPERM for such a group, the same answer it gives for a running
 * member owned by another user. The leader is reaped by this process's event
 * loop, whose poll phase can run after the timer that checks the deadline when
 * the runner is loaded; an orphan is reaped by init or a subreaper on its own
 * schedule. A dead member holds nothing a later test needs, so a group whose
 * listed members are all dead counts as gone, whatever the probe said.
 *
 * An unknown member is reported alive, never assumed dead: when the members
 * cannot be listed, the group is running. When none is listed although the
 * probe found the group, the group emptied in between only if the listing sees
 * every process. macOS `ps -A` does; Linux `/proc` can hide other users'
 * processes (`hidepid`), and on Linux EPERM means exactly such a member, so
 * there the probe's answer stands.
 */
function subprocessGroupRunning(proc: ChildProcess): boolean {
  const probe = probeSubprocessGroup(proc);
  if (probe === "absent") return false;
  if (process.platform === "win32" || typeof proc.pid !== "number") return true;
  const members = processGroupMembers(proc.pid);
  if (members === null) return true;
  if (members.length === 0) return probe === "signalable" || process.platform === "linux";
  return members.some((member) => !memberIsDead(member));
}

/** How long a dead leader that this process spawned may take to be reaped. */
const LEADER_REAP_BOUND_MS = 2_000;

/**
 * Once the group is dead, wait for this process to reap a leader it spawned, so
 * a resolved teardown still means the child's exit status is known. A dead
 * child is reaped on the event loop's next poll phase; the bound only guards
 * against a caller handing in something that is not a real child.
 */
async function leaderReaped(proc: ChildProcess): Promise<void> {
  if (typeof proc.pid !== "number" || proc.exitCode !== null || proc.signalCode !== null) return;
  const leader = processGroupMembers(proc.pid)?.find((member) => member.pid === proc.pid);
  if (!leader || leader.ppid !== process.pid) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    new Promise<void>((resolve) => proc.once("exit", () => resolve())),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, LEADER_REAP_BOUND_MS);
    }),
  ]);
  clearTimeout(timer);
}

/** The group's members still listed, for a failure that has to name them. */
function survivorsDescription(proc: ChildProcess): string {
  if (typeof proc.pid !== "number") return "";
  const members = processGroupMembers(proc.pid, { detail: true });
  if (members === null) return " (its members could not be listed)";
  if (members.length === 0) return " (no member is listed any more)";
  return `: ${describeGroupMembers(members)}`;
}

/**
 * A detached leader must never leave an unowned descendant behind. Reap any
 * survivor immediately, then keep a non-blocking watcher until the numeric
 * process-group id is definitely absent so it cannot go stale in liveGroups.
 */
function reapAfterLeaderExit(proc: ChildProcess, pid: number): void {
  if (process.platform === "win32") {
    const record = windowsGroups.get(pid);
    if (!record || record.proc !== proc) return;
    void record.tree
      .kill()
      .then(() => {
        if (!record.tree.alive) unregisterSubprocessGroup(proc);
      })
      .catch(() => {
        // Keep failed cleanup registered; normal teardown or the exit sweep retries.
      });
    return;
  }
  if (!subprocessGroupExists(proc)) {
    liveGroups.delete(pid);
    return;
  }
  signalGroup(proc, "SIGKILL");
  const watch = (): void => {
    if (!subprocessGroupExists(proc)) {
      liveGroups.delete(pid);
      return;
    }
    const timer = setTimeout(watch, 25);
    timer.unref();
  };
  watch();
}

/** How often a waiting teardown lists the group's members to look past dead ones. */
const MEMBER_LISTING_INTERVAL_MS = 250;

/**
 * Resolve true only when no member of the process group is running within `ms`.
 * The probe is cheap and runs every 25 ms; listing members costs a scan of every
 * process, so it runs every MEMBER_LISTING_INTERVAL_MS and once more before
 * giving up.
 */
async function groupGoneWithin(proc: ChildProcess, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  let nextListing = Date.now() + MEMBER_LISTING_INTERVAL_MS;
  for (;;) {
    if (!subprocessGroupExists(proc)) return true;
    const now = Date.now();
    const remaining = deadline - now;
    if (remaining <= 0 || now >= nextListing) {
      if (!subprocessGroupRunning(proc)) return true;
      if (remaining <= 0) return false;
      nextListing = now + MEMBER_LISTING_INTERVAL_MS;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(25, remaining)));
  }
}

/**
 * How long killed members still on their way out may take to finish. The
 * kernel holds a SIGKILL until a blocked call returns, and the exit path itself
 * writes back and closes files, so on a runner whose disk is being throttled
 * dying can take longer than the ordinary SIGKILL grace. Finite, so a member
 * stuck in the kernel for good still fails.
 */
const UNINTERRUPTIBLE_KILL_GRACE_MS = 30_000;

/**
 * After SIGKILL's grace has run out: wait up to `ms` for the group to go, as
 * long as every member still running is on its way out
 * (`memberStillActingOnKill`): in uninterruptible sleep, whose pending SIGKILL
 * takes effect once its I/O returns, or already carrying the kill. A dying
 * member alternates between running and disk sleep as its exit path does I/O,
 * so one sample in a running state must not end the wait when the kernel
 * reports the kill as pending or the teardown as begun.
 *
 * `not-blocked` when some running member shows no sign of the kill, or the
 * members cannot be listed before any was seen on its way out: nothing will
 * finish that member later, so the wait would only delay the failure. A
 * listing that fails once the wait has begun is retried on the next poll.
 */
async function killedMembersGoneWithin(
  proc: ChildProcess,
  ms: number,
): Promise<"gone" | "timeout" | "not-blocked"> {
  if (process.platform === "win32" || typeof proc.pid !== "number") return "not-blocked";
  const deadline = Date.now() + ms;
  let waiting = false;
  for (;;) {
    if (!subprocessGroupRunning(proc)) return "gone";
    const members = processGroupMembers(proc.pid);
    if (members === null) {
      if (!waiting) return "not-blocked";
    } else {
      const running = members.filter((member) => !memberIsDead(member));
      if (running.length === 0) return subprocessGroupRunning(proc) ? "not-blocked" : "gone";
      if (!running.every(memberStillActingOnKill)) return "not-blocked";
      waiting = true;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) return "timeout";
    await new Promise<void>((resolve) =>
      setTimeout(resolve, Math.min(MEMBER_LISTING_INTERVAL_MS, remaining)),
    );
  }
}

const terminations = new WeakMap<ChildProcess, Promise<void>>();

interface TerminateOptions {
  initialSignal?: NodeJS.Signals;
  termGraceMs?: number;
  killGraceMs?: number;
  /** The further wait for killed members still on their way out to finish. */
  uninterruptibleGraceMs?: number;
}

/**
 * Terminate a detached child's process group, escalating if it does not go.
 *
 * Two properties are load-bearing:
 *
 * 1. The group stays *registered* until every member is confirmed dead. A caller
 *    whose hook times out mid-teardown then still leaves a tracked group for
 *    the exit/signal reaper to sweep. Untracking first and awaiting an exit
 *    that never arrives would disarm the very net this module provides.
 * 2. The wait is bounded and escalates to SIGKILL. A child blocked in a long
 *    native call may never run the requested graceful-stop handler, so an
 *    unbounded wait would hang the hook until the runner's timeout killed it —
 *    stranding the child. Members still on their way out when SIGKILL's grace
 *    runs out (in uninterruptible sleep, or already carrying the kill) get a
 *    further, separately bounded wait: the kernel finishes them once their I/O
 *    returns.
 * Concurrent lifecycle owners join the same cleanup and retain its ownership fence.
 */
export function killSubprocessGroup(
  proc: ChildProcess,
  opts: TerminateOptions = {},
): Promise<void> {
  const existing = terminations.get(proc);
  if (existing) return existing;
  const pending = Promise.resolve().then(() => terminateSubprocessGroup(proc, opts));
  terminations.set(proc, pending);
  void pending
    .finally(() => {
      if (terminations.get(proc) === pending) terminations.delete(proc);
    })
    .catch(() => {});
  return pending;
}

async function terminateSubprocessGroup(
  proc: ChildProcess,
  opts: TerminateOptions = {},
): Promise<void> {
  const owned = getOwnedE2EProcess(proc);
  if (owned) {
    installHandlers();
    ownedJobs.add(owned);
    try {
      await owned.stop(opts);
    } catch (error) {
      if (ownedProcessCleanupReceipt(error) !== undefined) ownedJobs.add(owned);
      else if (owned.joinConfirmed) ownedJobs.delete(owned);
      throw error;
    }
    if (owned.joinConfirmed) ownedJobs.delete(owned);
    return;
  }
  const initialSignal = opts.initialSignal ?? "SIGTERM";
  const termGraceMs = opts.termGraceMs ?? 5_000;
  const killGraceMs = opts.killGraceMs ?? 2_000;
  const uninterruptibleGraceMs = opts.uninterruptibleGraceMs ?? UNINTERRUPTIBLE_KILL_GRACE_MS;
  if (process.platform === "win32" && typeof proc.pid === "number") {
    if (
      !windowsGroups.has(proc.pid) &&
      !liveGroups.has(proc.pid) &&
      (proc.exitCode !== null || proc.signalCode !== null)
    )
      return;
    if (!windowsGroups.has(proc.pid)) await registerSubprocessGroup(proc);
    const record = windowsGroups.get(proc.pid)!;
    const goneWithin = (ms: number): Promise<boolean> =>
      waitForWindowsTreeExit(
        record.tree,
        () => proc.exitCode !== null || proc.signalCode !== null,
        ms,
      );
    if (
      initialSignal !== "SIGKILL" &&
      (await requestChildShutdown(proc)) &&
      (await goneWithin(termGraceMs))
    ) {
      unregisterSubprocessGroup(proc);
      return;
    }
    await record.tree.kill();
    if (await goneWithin(killGraceMs)) {
      unregisterSubprocessGroup(proc);
      return;
    }
    throw new Error(`subprocess group ${proc.pid} survived ${initialSignal} and SIGKILL`);
  }
  const gone = async (): Promise<void> => {
    await leaderReaped(proc);
    unregisterSubprocessGroup(proc);
  };
  if (!subprocessGroupRunning(proc)) return gone();
  signalGroup(proc, initialSignal);
  if (await groupGoneWithin(proc, termGraceMs)) return gone();
  signalGroup(proc, "SIGKILL");
  if (await groupGoneWithin(proc, killGraceMs)) return gone();
  const blocked = await killedMembersGoneWithin(proc, uninterruptibleGraceMs);
  if (blocked === "gone") return gone();
  const stuck =
    blocked === "timeout"
      ? `, and its members still acting on SIGKILL (in uninterruptible sleep, state D or U, or already exiting) had not finished after a further ${uninterruptibleGraceMs} ms`
      : "";
  throw new Error(
    `subprocess group ${proc.pid ?? "with no pid"} survived ${initialSignal} and SIGKILL${stuck}${survivorsDescription(proc)}`,
  );
}

/** Test-only: force a reap of all registered groups. */
export function reapAllForTest(): void {
  reapAll();
}

/** Test-only: how many groups are currently tracked. */
export function liveGroupCountForTest(): number {
  return liveGroups.size + ownedJobs.size;
}
