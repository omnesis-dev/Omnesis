// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * WriterTaskRunner integration test — spawns the real writer worker
 * against a temp DB and verifies Scheduler + WriterTaskRunner work
 * end-to-end.
 *
 * Validates:
 *   - One task in flight at a time (concurrency=1).
 *   - Result values flow back as TaskOutcome `{kind:"done"}`.
 *   - Worker errors surface as TaskExecutionError.
 *   - Yieldable ops (when Phase 3 lands handlers that return a yield-
 *     shaped value) flow through unchanged. Tested here against a
 *     fake op definition would require a worker change; deferred.
 */

import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { Scheduler } from "../scheduler.js";
import { TaskExecutionError } from "../types.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { WriterTaskRunner } from "./writer.js";
import type { Task, TaskOutcome } from "../types.js";
import type { WalCheckpointRun } from "../../workers/wal-checkpoint.js";

function testDbPath(): string {
  return fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`);
}

function cleanupDb(path: string): void {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (existsSync(path + suffix)) unlinkSync(path + suffix);
  }
}

// Worker file lives in src/workers/writer-worker.ts; resolve relative
// to this test file's location.
const WORKER_URL = new URL("../../workers/writer-worker.ts", import.meta.url);
const LOADER_URL = new URL("../../workers/register-tsx.mjs", import.meta.url).href;

describe("WriterTaskRunner — end-to-end with Scheduler", () => {
  let dbPath: string;
  let scheduler: Scheduler;
  let runner: WriterTaskRunner;

  beforeEach(async () => {
    dbPath = testDbPath();
    // Create + migrate the DB on main thread first; the worker opens
    // with fileMustExist:true.
    const db = createFreshTestDatabase(dbPath);
    db.close();

    runner = new WriterTaskRunner({
      gatewayDbPath: dbPath,
      journalMode: "WAL",
      heartbeatIntervalMs: 1_000,
      heartbeatWarnGapMs: 10_000,
      workerUrl: WORKER_URL,
      workerExecArgv: ["--import", LOADER_URL],
    });
    scheduler = new Scheduler({ enablePreemption: false });
    scheduler.registerRunner(runner);
    await scheduler.start();
  });

  afterEach(async () => {
    await scheduler.dispose();
    cleanupDb(dbPath);
  });

  test("dispatches a known op and resolves with its value", async () => {
    // Empty upsert — no-op write that exercises the dispatch path.
    const t: Task<unknown[], unknown> = {
      name: "db.upsertDocuments",
      runner: "writer",
      priority: "realtime",
      async run(): Promise<TaskOutcome<unknown[], unknown>> {
        throw new Error("worker tasks don't run on main");
      },
    };
    const result = await scheduler.enqueue(t, [[]]);
    expect(result).toEqual({
      rejectedSourceIds: [],
      ignoredReplicaDocuments: [],
      suppressedDocuments: [],
    });
  });

  test("unknown op surfaces as TaskExecutionError", async () => {
    const t: Task<unknown[], unknown> = {
      name: "not.a.real.op",
      runner: "writer",
      priority: "user",
      async run(): Promise<TaskOutcome<unknown[], unknown>> {
        throw new Error("worker tasks don't run on main");
      },
    };
    await expect(scheduler.enqueue(t, [])).rejects.toThrow(TaskExecutionError);
  });

  test("processes multiple tasks in submission order (concurrency=1)", async () => {
    const t: Task<unknown[], unknown> = {
      name: "db.upsertDocuments",
      runner: "writer",
      priority: "realtime",
      async run(): Promise<TaskOutcome<unknown[], unknown>> {
        throw new Error("worker tasks don't run on main");
      },
    };
    const results = await Promise.all([
      scheduler.enqueue(t, [[]]),
      scheduler.enqueue(t, [[]]),
      scheduler.enqueue(t, [[]]),
    ]);
    expect(results).toEqual([
      { rejectedSourceIds: [], ignoredReplicaDocuments: [], suppressedDocuments: [] },
      { rejectedSourceIds: [], ignoredReplicaDocuments: [], suppressedDocuments: [] },
      { rejectedSourceIds: [], ignoredReplicaDocuments: [], suppressedDocuments: [] },
    ]);
  });

  // The CPU time an op reports is what tells a slow op that computes from
  // one that waits. Measured process-wide, a writer op blocked on a lock
  // would be charged with whatever every other thread burned meanwhile, and
  // a wait on a slow machine would read as heavy work.
  test("an op waiting on the write lock reports its own thread's CPU, not other threads'", async () => {
    const holder = new Database(dbPath);
    holder.exec("BEGIN IMMEDIATE");
    const t: Task<unknown[], unknown> = {
      name: "lab.initialize",
      runner: "writer",
      priority: "user",
      async run(): Promise<TaskOutcome<unknown[], unknown>> {
        throw new Error("worker tasks don't run on main");
      },
    };
    const busyCpuMs = 300;
    const pending = scheduler.enqueue(t, [{ brain: false }]);
    try {
      // Let the writer take the op and block on the lock, then keep this
      // thread busy for a fixed amount of CPU while it waits.
      await new Promise((resolve) => setImmediate(resolve));
      const start = process.threadCpuUsage();
      for (;;) {
        const spent = process.threadCpuUsage(start);
        if ((spent.user + spent.system) / 1_000 >= busyCpuMs) break;
      }
    } finally {
      holder.exec("COMMIT");
      holder.close();
    }
    await pending;
    const stats = scheduler.taskStats("lab.initialize", 60);
    expect(stats?.count).toBe(1);
    expect(stats?.totalCpuMs).toBeLessThan(busyCpuMs / 2);
  });

  test("a quiet writer checkpoints what it wrote and reports it in the scheduler metrics", async () => {
    expect(scheduler.snapshot(60).walCheckpoints).toMatchObject({ runs: 0, lastLogFrames: null });
    const t: Task<unknown[], unknown> = {
      name: "db.setSyncState",
      runner: "writer",
      priority: "realtime",
      async run(): Promise<TaskOutcome<unknown[], unknown>> {
        throw new Error("worker tasks don't run on main");
      },
    };
    await scheduler.enqueue(t, ["synth-source", { type: "incremental" }, undefined]);
    const deadline = Date.now() + 5_000;
    while ((scheduler.snapshot(60).walCheckpoints?.runs ?? 0) === 0 && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 50));
    const metrics = scheduler.snapshot(60).walCheckpoints!;
    expect(metrics.runs).toBeGreaterThan(0);
    expect(metrics.lifetime.runs).toBe(metrics.runs);
    expect(metrics.lastLogFrames).toBeGreaterThan(0);
    expect(metrics.lastCheckpointedFrames).toBe(metrics.lastLogFrames);
    expect(metrics.maxMs).toBeLessThan(1_000);
  });
});

/**
 * The writer watchdog's line. A gateway whose writer is wedged is the
 * shape most user-visible slowness takes, and the one fact worth having in
 * the journal at that moment is which op is holding it — knowable here,
 * where the op's own slow-op line only arrives once it finishes.
 */
describe("writer watchdog description", () => {
  type Inflight = Map<number, { taskName: string; dispatchedAtMs: number }>;
  function describe_(entries: Array<[number, string, number]>): string {
    const runner = Object.create(WriterTaskRunner.prototype) as {
      inflight: Inflight;
      describeInflight(): string;
    };
    runner.inflight = new Map(
      entries.map(([id, taskName, dispatchedAtMs]) => [id, { taskName, dispatchedAtMs }]),
    );
    return runner.describeInflight();
  }

  test("says so plainly when nothing is dispatched", () => {
    expect(describe_([])).toBe("nothing dispatched");
  });

  test("names each held op oldest first, with how long it has been held", () => {
    const now = Date.now();
    const line = describe_([
      [2, "io.recent", now - 3_000],
      [1, "links.upsertExtractedLinksBatch", now - 458_000],
    ]);
    // Oldest first: the op that has been held longest is the one that
    // explains the stall, and it must not be buried behind newer arrivals.
    expect(line).toBe("holding: links.upsertExtractedLinksBatch for 458s, io.recent for 3s");
  });
});

describe("writer WAL cut metrics", () => {
  test("count the steps that cut the WAL file and the bytes they cut, apart from copies", () => {
    const runner = new WriterTaskRunner({
      gatewayDbPath: testDbPath(),
      journalMode: "WAL",
      workerUrl: WORKER_URL,
    });
    const record = (
      runner as unknown as { recordCheckpoint(run: WalCheckpointRun): void }
    ).recordCheckpoint.bind(runner);
    record({ mode: "RESTART", outcome: "rewound", log: 0, checkpointed: 0, ms: 1 });
    record({ mode: "CUT", outcome: "cut", log: 3, checkpointed: 0, cutBytes: 4_096, ms: 1 });
    record({ mode: "CUT", outcome: "cut", log: 5, checkpointed: 0, cutBytes: 1_024, ms: 1 });
    record({ mode: "PASSIVE", outcome: "copied", log: 5, checkpointed: 5, ms: 1 });
    const metrics = runner.walCheckpointMetrics(60)!;
    expect(metrics).toMatchObject({ runs: 4, rewinds: 1, cuts: 2, cutBytes: 5_120 });
    expect(metrics.lifetime).toMatchObject({ runs: 4, rewinds: 1, cuts: 2, cutBytes: 5_120 });
  });
});

describe("writer deferred-rewind streak", () => {
  type Outcome = WalCheckpointRun["outcome"];
  function streakAfter(outcomes: Outcome[]) {
    const runner = new WriterTaskRunner({
      gatewayDbPath: testDbPath(),
      journalMode: "WAL",
      workerUrl: WORKER_URL,
    });
    const record = (
      runner as unknown as { recordCheckpoint(run: WalCheckpointRun): void }
    ).recordCheckpoint.bind(runner);
    for (const outcome of outcomes)
      record({ mode: "RESTART", outcome, log: 0, checkpointed: 0, ms: 1 });
    const metrics = runner.walCheckpointMetrics(60)!;
    return { windowed: metrics.maxDeferredStreak, lifetime: metrics.lifetime.maxDeferredStreak };
  }

  test("is zero when no rewind was deferred", () => {
    expect(streakAfter(["copied", "rewound", "copied", "rewound"])).toEqual({
      windowed: 0,
      lifetime: 0,
    });
  });

  test("is the longest run of deferrals a rewind ended, uninterrupted by copies", () => {
    expect(
      streakAfter(["deferred", "rewound", "deferred", "copied", "deferred", "deferred", "rewound"]),
    ).toEqual({ windowed: 3, lifetime: 3 });
  });

  test("counts a streak no rewind has ended yet", () => {
    expect(
      streakAfter([
        "deferred",
        "deferred",
        "rewound",
        "deferred",
        "deferred",
        "deferred",
        "deferred",
      ]),
    ).toEqual({ windowed: 4, lifetime: 4 });
  });
});
