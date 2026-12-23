// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChildProcess } from "node:child_process";
import type { ProcessGroupMember } from "./process-group-members.js";

/**
 * The group the reaper sees: its listed members, and whether `kill(-pgid, 0)`
 * still finds it. A real process stays in uninterruptible sleep only while the
 * kernel holds its I/O, which a test cannot arrange on demand, so the member
 * listing and the probe are faked and the clock is driven by hand.
 */
const group = vi.hoisted(() => ({
  /** `null`: the listing fails, as `processGroupMembers` reports it. */
  members: [] as ProcessGroupMember[] | null,
  exists: true,
}));

vi.mock("./process-group-members.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./process-group-members.js")>();
  return { ...actual, processGroupMembers: () => group.members?.map((m) => ({ ...m })) ?? null };
});

const { killSubprocessGroup, liveGroupCountForTest, registerSubprocessGroup, reapAllForTest } =
  await import("./subprocess-reaper.js");

const PGID = 2_000_000_001;

function member(
  pid: number,
  state: string,
  signs: Pick<ProcessGroupMember, "exiting" | "killPending"> = {},
): ProcessGroupMember {
  return { pid, ppid: PGID - 1, state, command: "MainThread", ...signs };
}

describe.skipIf(process.platform === "win32")(
  "killSubprocessGroup with members in uninterruptible sleep",
  () => {
    let proc: ChildProcess;
    let outcome: { settled: boolean; error?: Error };

    beforeEach(async () => {
      vi.useFakeTimers();
      group.exists = true;
      group.members = [];
      vi.spyOn(process, "kill").mockImplementation((target: number, signal?: string | number) => {
        if (target !== -PGID) return true;
        if ((signal === 0 || signal === undefined) && !group.exists)
          throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
        return true;
      });
      proc = new EventEmitter() as ChildProcess;
      Object.assign(proc, { pid: PGID, exitCode: null, signalCode: null, kill: () => false });
      await registerSubprocessGroup(proc);
    });

    afterEach(() => {
      reapAllForTest();
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    function start(uninterruptibleGraceMs?: number): void {
      outcome = { settled: false };
      void killSubprocessGroup(proc, {
        termGraceMs: 1_000,
        killGraceMs: 1_000,
        ...(uninterruptibleGraceMs === undefined ? {} : { uninterruptibleGraceMs }),
      }).then(
        () => {
          outcome.settled = true;
        },
        (error: Error) => {
          outcome = { settled: true, error };
        },
      );
    }

    it("waits for a killed member in disk sleep to act on SIGKILL once its I/O returns", async () => {
      // The group the hosted runner reported: the gateway blocked in block-I/O
      // throttling, and a child of it already dead.
      group.members = [member(PGID, "D"), member(PGID + 12, "Z")];
      start();

      // Well past SIGTERM's and SIGKILL's grace, the member is still in the kernel.
      await vi.advanceTimersByTimeAsync(5_000);
      expect(outcome.settled).toBe(false);
      expect(liveGroupCountForTest()).toBe(1);

      // Its I/O returns, the pending SIGKILL takes effect, and the group is gone.
      group.members = [];
      group.exists = false;
      await vi.advanceTimersByTimeAsync(500);
      expect(outcome).toEqual({ settled: true });
      expect(liveGroupCountForTest()).toBe(0);
    });

    it("still fails, naming the disk-sleep wait, when the member never leaves the kernel", async () => {
      group.members = [member(PGID, "D")];
      start(10_000);

      await vi.advanceTimersByTimeAsync(11_000);
      expect(outcome.settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1_500);

      expect(outcome.error?.message).toBe(
        `subprocess group ${PGID} survived SIGTERM and SIGKILL, and its members still acting on ` +
          `SIGKILL (in uninterruptible sleep, state D or U, or already exiting) had not finished ` +
          `after a further 10000 ms: ` +
          `pid ${PGID} (MainThread) state D ppid ${PGID - 1}`,
      );
      expect(liveGroupCountForTest()).toBe(1);
    });

    it("gives a running member no further wait after SIGKILL's grace", async () => {
      group.members = [member(PGID, "S"), member(PGID + 12, "D")];
      start(10_000);

      await vi.advanceTimersByTimeAsync(2_500);

      expect(outcome.error?.message).toBe(
        `subprocess group ${PGID} survived SIGTERM and SIGKILL: ` +
          `pid ${PGID} (MainThread) state S ppid ${PGID - 1}; ` +
          `pid ${PGID + 12} (MainThread) state D ppid ${PGID - 1}`,
      );
      expect(liveGroupCountForTest()).toBe(1);
    });

    it("stops waiting as soon as a member in disk sleep is seen running again", async () => {
      group.members = [member(PGID, "D")];
      start(10_000);

      await vi.advanceTimersByTimeAsync(3_000);
      expect(outcome.settled).toBe(false);
      group.members = [member(PGID, "R")];
      await vi.advanceTimersByTimeAsync(300);

      expect(outcome.error?.message).toBe(
        `subprocess group ${PGID} survived SIGTERM and SIGKILL: ` +
          `pid ${PGID} (MainThread) state R ppid ${PGID - 1}`,
      );
    });

    it("keeps waiting while a killed member alternates between disk sleep and running on its way out", async () => {
      // The group the hosted runner reported a second time: the gateway leader
      // blocked in block-I/O throttling, its children already dead. Once its
      // blocked call returns, the leader runs its exit path, which closes and
      // writes back files on the same throttled disk, so it shows R between
      // stretches of D until it is gone.
      const dead = [
        member(PGID + 8, "Z"),
        member(PGID + 77, "Z"),
        member(PGID + 87, "Z"),
        member(PGID + 96, "Z"),
      ];
      group.members = [member(PGID, "D"), ...dead];
      start();

      // SIGTERM's and SIGKILL's grace (2 s) have run out; the leader is in D.
      await vi.advanceTimersByTimeAsync(2_500);
      expect(outcome.settled).toBe(false);

      // Its I/O returns: SIGKILL is pending and about to be acted on.
      group.members = [member(PGID, "R", { killPending: true }), ...dead];
      await vi.advanceTimersByTimeAsync(500);
      expect(outcome.settled).toBe(false);

      // In its exit path, between writes and blocked on them.
      group.members = [member(PGID, "R", { exiting: true }), ...dead];
      await vi.advanceTimersByTimeAsync(500);
      expect(outcome.settled).toBe(false);
      group.members = [member(PGID, "D", { exiting: true }), ...dead];
      await vi.advanceTimersByTimeAsync(500);
      expect(outcome.settled).toBe(false);
      expect(liveGroupCountForTest()).toBe(1);

      group.members = [];
      group.exists = false;
      await vi.advanceTimersByTimeAsync(500);
      expect(outcome).toEqual({ settled: true });
      expect(liveGroupCountForTest()).toBe(0);
    });

    it("retries a member listing that fails once the wait has begun", async () => {
      group.members = [member(PGID, "D"), member(PGID + 12, "Z")];
      start();

      await vi.advanceTimersByTimeAsync(2_500);
      expect(outcome.settled).toBe(false);
      group.members = null;
      await vi.advanceTimersByTimeAsync(500);
      expect(outcome.settled).toBe(false);
      group.members = [member(PGID, "D"), member(PGID + 12, "Z")];
      await vi.advanceTimersByTimeAsync(500);
      expect(outcome.settled).toBe(false);

      group.members = [];
      group.exists = false;
      await vi.advanceTimersByTimeAsync(500);
      expect(outcome).toEqual({ settled: true });
    });

    it("gives no further wait when the members cannot be listed at all", async () => {
      group.members = null;
      start(10_000);

      await vi.advanceTimersByTimeAsync(2_500);

      expect(outcome.error?.message).toBe(
        `subprocess group ${PGID} survived SIGTERM and SIGKILL (its members could not be listed)`,
      );
      expect(liveGroupCountForTest()).toBe(1);
    });

    it("still fails at the bound when a member stays in its exit path", async () => {
      group.members = [member(PGID, "R", { exiting: true })];
      start(10_000);

      await vi.advanceTimersByTimeAsync(11_000);
      expect(outcome.settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1_500);

      expect(outcome.error?.message).toBe(
        `subprocess group ${PGID} survived SIGTERM and SIGKILL, and its members still acting on ` +
          `SIGKILL (in uninterruptible sleep, state D or U, or already exiting) had not finished ` +
          `after a further 10000 ms: pid ${PGID} (MainThread) state R ppid ${PGID - 1} exiting`,
      );
      expect(liveGroupCountForTest()).toBe(1);
    });
  },
);
