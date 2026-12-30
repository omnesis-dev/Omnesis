// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The stall monitor end to end on a real watchdog thread: this test's own
 * thread is blocked by a busy loop, and the stall has to come back named.
 *
 * Nothing asserts how fast anything is. A blocked loop can only be measured
 * as longer than it was under load, never shorter, so durations are checked
 * against a floor well below the busy time, and every wait polls for the
 * outcome until the test's budget is nearly spent.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectWindowsPrivatePathSync, resolveWorkerEntry } from "@omnesis/core";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { listProfileSummaries, type ProfileSummary } from "./flight-recorder.js";
import { withActivity } from "./main-activity.js";
import { StallMonitor } from "./stall-monitor.js";
import { epochNowMs } from "./stall-protocol.js";
import type { StallReport, StallView } from "./stall-report.js";
import type { StallSettings } from "./stall-settings.js";

const WATCHDOG = resolveWorkerEntry(
  "../workers/stall-watchdog-worker.ts",
  import.meta.url,
  "../workers/register-tsx.mjs",
);
const CODE_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

/** Hold this thread for `ms` of wall time. */
function spin(ms: number): number {
  const end = performance.now() + ms;
  let x = 0;
  while (performance.now() < end) x += Math.sqrt(x + 1);
  return x;
}

/** A frame with a name of its own, for the profile to find. */
function spinForStallTest(ms: number): number {
  return spin(ms);
}

/** Another, for the snapshot of an unmarked stall to find. */
function unmarkedStallForTest(ms: number): number {
  return spin(ms);
}

/** The first of two back-to-back activities, for a snapshot to land in. */
function firstOfTwoForStallTest(ms: number): number {
  return spin(ms);
}

/**
 * Every wait in a test shares one deadline, a little short of the test's own
 * Vitest timeout. A watchdog that never arms, or never reports the stall a
 * test is waiting for, then fails with an error naming what was awaited and
 * what the watchdog had reported, instead of Vitest's bare test timeout;
 * and a slow start on a loaded runner still has the whole budget.
 */
const MARGIN_MS = 2_000;
let startedAt = 0;
let deadline = 0;
/** How far into the test its last monitor reported ready, for a failure message. */
let armedAfterMs: number | null = null;
beforeEach(({ task }) => {
  startedAt = Date.now();
  deadline = startedAt + task.timeout - MARGIN_MS;
  armedAfterMs = null;
});

/** Poll `read` until it returns a value; past the deadline, fail naming `what`. */
async function eventually<T>(
  what: string,
  read: () => Promise<T | undefined>,
  seen: () => Promise<string> = async () => "",
): Promise<T> {
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) {
      const detail = await seen();
      throw new Error(
        `test budget spent waiting for ${what}` +
          (detail ? `; the watchdog had reported: ${detail}` : ""),
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** The stalls a monitor has recorded, as a failure message lists them. */
async function recordedStalls(m: StallMonitor): Promise<string> {
  const { recent, enabled } = await read(m);
  const stalls = recent.map(
    (s) => `${s.durationMs}ms ${s.attribution} activity=${s.activity ?? "none"}`,
  );
  return `armed ${armedAfterMs}ms into the test, ${enabled ? "running" : "not running"}; ${stalls.length > 0 ? stalls.join(", ") : "no stalls"}`;
}

/** Wait for the first recorded stall that matches `match`. */
function stallWhere(
  m: StallMonitor,
  what: string,
  match: (s: StallView) => boolean,
): Promise<StallView> {
  return eventually(
    what,
    async () => (await read(m)).recent.find(match),
    () => recordedStalls(m),
  );
}

const dirs: string[] = [];
const monitors: StallMonitor[] = [];
afterEach(async () => {
  for (const m of monitors.splice(0)) await m.dispose();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function startMonitor(
  profile: StallSettings["profile"] = null,
  ongoingReportMs?: number,
): Promise<{
  monitor: StallMonitor;
  profileDir: string;
}> {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-stalls-"));
  dirs.push(dir);
  const profileDir = join(dir, "diagnostics", "stalls");
  const monitor = new StallMonitor({
    settings: { enabled: true, thresholdMs: 200, warnMs: 60_000, profile },
    workerEntry: WATCHDOG,
    profileDir,
    codeRoot: CODE_ROOT,
    ...(ongoingReportMs !== undefined ? { ongoingReportMs } : {}),
  });
  monitors.push(monitor);
  monitor.start();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      monitor.ready,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `test budget spent waiting for the watchdog thread to report ready (${monitor.running ? "still starting" : "exited"})`,
              ),
            ),
          deadline - Date.now(),
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  armedAfterMs = Date.now() - startedAt;
  return { monitor, profileDir };
}

const read = (m: StallMonitor): Promise<StallReport> =>
  m.report({ windowMinutes: 10, minMs: 0, limit: 50 });

/** How a trial's stall reads in a failure message. */
function describeTrial(s: StallView, busyFrom: number, busyMs: number): string {
  const offset = Date.parse(s.startedAt) - busyFrom;
  return (
    `${s.durationMs}ms stall starting ${offset}ms from a ${Math.round(busyMs)}ms busy loop, ` +
    `${s.attribution} activity=${s.activity ?? "none"}` +
    (s.code
      ? ` (snapshot in ${s.codeActivity ?? "no activity"}, ${s.codeSampledAfterMs}ms in)`
      : "")
  );
}

/**
 * Block this thread for 800 ms inside `test.outer` > `test.busy`, and return the
 * stall recorded over it once one is named for `test.busy`.
 *
 * A stall is named for the activity most of the watchdog's samples saw while
 * the heartbeat was overdue, and its gap ends only when this thread stamps its
 * next heartbeat. On an oversubscribed runner this thread can wait for the CPU
 * after the busy loop returns, or collect garbage, for longer than the loop
 * ran: the watchdog then samples mostly a thread in no activity, and the stall
 * is rightly named for none. Such a trial says nothing about naming, so the
 * loop runs again, in a gap of its own, until a stall it held is recorded.
 * A watchdog that never names the activity still fails, listing every trial.
 */
async function busyStall(m: StallMonitor): Promise<StallView> {
  const trials: string[] = [];
  for (;;) {
    const from = epochNowMs();
    withActivity("test.outer", () => withActivity("test.busy", () => spin(800)));
    const to = epochNowMs();
    // The stall whose gap held the loop: it began before the loop ended and
    // ended at the first heartbeat after it (to the millisecond, as rounded).
    const stall = await stallWhere(
      m,
      `a stall over busy loop ${trials.length + 1}` +
        (trials.length > 0 ? ` (earlier trials: ${trials.join("; ")})` : ""),
      (s) => {
        const start = Date.parse(s.startedAt);
        return start <= to && start + s.durationMs >= to - 2;
      },
    );
    if (stall.activity === "test.busy") return stall;
    trials.push(describeTrial(stall, from, to - from));
  }
}

describe("StallMonitor", () => {
  test("names the activity a real stall was running in", async () => {
    const { monitor } = await startMonitor();

    const stall = await busyStall(monitor);
    expect(stall).toMatchObject({
      attribution: "running",
      culprit: "test.busy",
      outer: "test.outer",
    });
    expect(stall.durationMs).toBeGreaterThanOrEqual(400);

    const report = await read(monitor);
    expect(report.enabled).toBe(true);
    expect(report.ranking.find((r) => r.culprit === "test.busy")).toMatchObject({ count: 1 });
  });

  test("names asynchronous work whose continuation stalled", async () => {
    const { monitor } = await startMonitor();
    await withActivity("test.async", async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      spin(800);
    });

    const stall = await stallWhere(
      monitor,
      "a stall blamed on test.async",
      (s) => s.culprit === "test.async",
    );
    expect(stall).toMatchObject({
      activity: null,
      attribution: "in-flight",
      inFlight: ["test.async"],
    });
  });

  test("names the code of a stall no activity covers, from a snapshot taken while it lasts", async () => {
    const { monitor } = await startMonitor();
    unmarkedStallForTest(1_500);

    const stall = await stallWhere(monitor, "a stall of 1s or more", (s) => s.durationMs >= 1_000);
    expect(stall).toMatchObject({ activity: null, codeActivity: null, attribution: "code" });
    expect(stall.stack.map((f) => f.functionName)).toContain("unmarkedStallForTest");
    expect(stall.code?.file).toMatch(/stall-monitor\.test\.ts$/);
    expect(stall.culprit).toMatch(/stall-monitor\.test\.ts:\d+\)$/);
    // The snapshot began while the stall lasted.
    expect(stall.codeSampledAfterMs).toBeGreaterThan(0);
    expect(stall.codeSampledAfterMs).toBeLessThan(stall.durationMs);
  });

  test("says which activity a snapshot sampled when the stall is named for another", async () => {
    const { monitor } = await startMonitor();
    // One gap, two activities back to back, as timers that fall due together
    // run: the snapshot lands in the first, the second holds most of the gap.
    withActivity("test.first", () => firstOfTwoForStallTest(3_000));
    withActivity("test.second", () => spin(6_000));

    const stall = await stallWhere(monitor, "a stall of 3s or more", (s) => s.durationMs >= 3_000);
    expect(stall).toMatchObject({ activity: "test.second", attribution: "running" });
    // The code is the first activity's, and the record says so rather than
    // presenting it as where the second one was.
    expect(stall.stack.map((f) => f.functionName)).toContain("firstOfTwoForStallTest");
    expect(stall.codeActivity).toBe("test.first");
  });

  test("logs a stall in native code while it lasts, naming its activity", async () => {
    // The watchdog thread writes this line itself, to the log file, because
    // the blocked main thread cannot.
    const logDir = mkdtempSync(join(tmpdir(), "omnesis-stalls-log-"));
    dirs.push(logDir);
    const logFile = join(logDir, "gateway.log");
    const previous = process.env.OMNESIS_LOG_FILE;
    process.env.OMNESIS_LOG_FILE = logFile;
    try {
      await startMonitor(null, 500);
    } finally {
      if (previous === undefined) delete process.env.OMNESIS_LOG_FILE;
      else process.env.OMNESIS_LOG_FILE = previous;
    }
    let during = "";
    withActivity("test.waiting", () =>
      withActivity("test.child", () => {
        // A child that reports what the log holds while this thread waits on it.
        during = execFileSync(process.execPath, [
          "-e",
          `setTimeout(() => process.stdout.write(require("fs").readFileSync(${JSON.stringify(logFile)}, "utf8")), 1500)`,
        ]).toString("utf8");
      }),
    );
    expect(during).toMatch(
      /WARN {2}\[gateway:stalls\] Main thread blocked for \d+s and counting, in test\.child \(within test\.waiting\)/,
    );
    // Once at the first bound, once when it doubled: not once per poll.
    const lines = readFileSync(logFile, "utf8").match(/Main thread blocked for/g) ?? [];
    expect(lines.length).toBeGreaterThanOrEqual(1);
    expect(lines.length).toBeLessThanOrEqual(2);
  });

  test("does not pin a stall in native code on the code that ran after it", async () => {
    const { monitor } = await startMonitor();
    // Blocked in native code: the profiler cannot start until it returns.
    execFileSync(process.execPath, ["-e", "setTimeout(() => {}, 1500)"]);
    spinForStallTest(100);

    const stall = await stallWhere(monitor, "a stall of 1s or more", (s) => s.durationMs >= 1_000);
    expect(stall).toMatchObject({
      code: null,
      codeSampledAfterMs: null,
      stack: [],
      attribution: "none",
    });
  });

  test(
    "profiles the main thread when stalls recur and keeps a summary of the code",
    { timeout: 60_000 },
    async () => {
      const { monitor, profileDir } = await startMonitor({
        minStallMs: 300,
        stallCount: 1,
        windowMs: 60_000,
        durationMs: 3_000,
        cooldownMs: 600_000,
        keep: 3,
      });
      // The stall that spends the budget; the capture starts after it.
      withActivity("test.trigger", () => spin(500));
      await eventually(
        "the flight recorder to start a capture",
        async () => (await read(monitor)).capturing ?? undefined,
        () => recordedStalls(monitor),
      );
      // The capture's profiler starts once any snapshot of the trigger stall has
      // finished, so keep the loop busy in bursts until a summary is kept.
      const [summary] = await eventually<ProfileSummary[]>("a kept profile summary", async () => {
        withActivity("test.profiled", () => spinForStallTest(600));
        await new Promise((resolve) => setTimeout(resolve, 300));
        const kept = await listProfileSummaries(profileDir);
        return kept.length > 0 ? kept : undefined;
      });
      expect(summary!.longRuns.length).toBeGreaterThan(0);
      expect(summary!.hottestCode?.file).toMatch(/stall-monitor\.test\.ts$/);
      const frames = summary!.topStacks.flatMap((s) => s.frames);
      expect(frames).toContainEqual(
        expect.objectContaining({
          functionName: "spinForStallTest",
          file: expect.stringMatching(/stall-monitor\.test\.ts$/),
        }),
      );
      for (const s of summary!.stalls) expect(s.profileId).toBe(summary!.id);
      expect(JSON.stringify(summary)).not.toContain(CODE_ROOT);
      if (process.platform === "win32")
        expect(
          inspectWindowsPrivatePathSync(join(profileDir, `${summary!.id}.json`), "file").private,
        ).toBe(true);
      else expect(statSync(join(profileDir, `${summary!.id}.json`)).mode & 0o777).toBe(0o600);

      const report = await eventually("the capture to finish", async () => {
        const r = await read(monitor);
        return r.capturing === null ? r : undefined;
      });
      expect(report.profiles.map((p) => p.id)).toEqual([summary!.id]);
      // The bursts the capture covered are recorded against it.
      expect(
        report.recent.some((s) => s.activity === "test.profiled" && s.profileId === summary!.id),
      ).toBe(true);
    },
  );

  test("does nothing when detection is off", async () => {
    const monitor = new StallMonitor({
      settings: { enabled: false, thresholdMs: 200, warnMs: 1_000, profile: null },
      workerEntry: WATCHDOG,
      profileDir: join(tmpdir(), "omnesis-stalls-absent"),
      codeRoot: CODE_ROOT,
    });
    monitors.push(monitor);
    monitor.start();
    const report = await read(monitor);
    expect(report).toMatchObject({ enabled: false, recent: [], profiles: [] });
  });
});
