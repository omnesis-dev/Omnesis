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
  members: [] as ProcessGroupMember[],
  exists: true,
}));

vi.mock("./process-group-members.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./process-group-members.js")>();
  return { ...actual, processGroupMembers: () => group.members.map((m) => ({ ...m })) };
});

const { killSubprocessGroup, liveGroupCountForTest, registerSubprocessGroup, reapAllForTest } =
  await import("./subprocess-reaper.js");

const PGID = 2_000_000_001;

function member(pid: number, state: string): ProcessGroupMember {
  return { pid, ppid: PGID - 1, state, command: "MainThread" };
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
        `subprocess group ${PGID} survived SIGTERM and SIGKILL, and its members in ` +
          `uninterruptible sleep (state D or U) had not acted on SIGKILL after a further 10000 ms: ` +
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
  },
);
