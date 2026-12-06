// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { Scheduler } from "../scheduler/scheduler.js";
import { IoTaskRunner } from "../scheduler/runners/io.js";
import { ioGateFromScheduler } from "../scheduler/io-ops.js";
import { BRAIN_ADMIN_READS, brainAdminReads, type BrainAdminReads } from "./admin-reads.js";
import { CognitionAdminQueryService } from "./cognition-admin-query-service.js";
import { KnowledgeQueryService } from "./knowledge/query-service.js";
import { enqueueCognitionRun, completeCognitionRun } from "./storage/run-queue.js";
import { saveKnowledgeNode } from "./knowledge/storage.js";
import type Database from "better-sqlite3";

const now = Date.parse("2027-03-10T12:00:00Z");
const settings = {
  knowledge: true,
  enabled: true,
  direction: "recent-first" as const,
  backlogTarget: 10,
  maxRunsPerDay: 20,
  maxRuns: 100,
  batchSize: 5,
  horizonMs: 365 * 86_400_000,
  recencyWindowMs: 30 * 86_400_000,
};
let path: string;
let db: Database.Database;
let scheduler: Scheduler;
let worker: BrainAdminReads;

beforeEach(async () => {
  path = fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(path);
  enqueueCognitionRun(db, { id: "active", kind: "synthesis", payload: {} }, now - 10);
  enqueueCognitionRun(db, { id: "settled", kind: "synthesis", payload: {} }, now - 20);
  completeCognitionRun(db, "settled", { usage: null, now: now - 5 });
  saveKnowledgeNode(
    db,
    {
      id: "example-page",
      kind: "wiki",
      title: "Workshop notes",
      markdown: "The workshop uses room three.",
      expectedRevision: 0,
      inputVersions: {},
    },
    now,
  );
  scheduler = new Scheduler({ enablePreemption: false });
  scheduler.registerRunner(
    new IoTaskRunner({
      gatewayDbPath: path,
      heartbeatIntervalMs: 1_000,
      heartbeatWarnGapMs: 10_000,
      workerUrl: new URL("../workers/io-worker.ts", import.meta.url),
      workerExecArgv: ["--import", new URL("../workers/register-tsx.mjs", import.meta.url).href],
    }),
  );
  await scheduler.start();
  worker = ioGateFromScheduler(scheduler);
});

afterEach(async () => {
  await scheduler.dispose();
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    if (existsSync(path + suffix)) unlinkSync(path + suffix);
});

it("returns identical exact status, discovery and pulse snapshots from the real io worker", async () => {
  const direct = brainAdminReads(db);
  expect(Object.keys(BRAIN_ADMIN_READS)).toHaveLength(4);
  expect(await worker.brainKnowledgeStatus()).toStrictEqual(await direct.brainKnowledgeStatus());
  expect(await worker.brainKnowledgeBootstrap(settings, now)).toStrictEqual(
    await direct.brainKnowledgeBootstrap(settings, now),
  );
  expect(
    await worker.brainBootstrap({ ...settings, knowledge: false }, { now, startedAt: now - 1000 }),
  ).toStrictEqual(
    await direct.brainBootstrap({ ...settings, knowledge: false }, { now, startedAt: now - 1000 }),
  );
  const pulse = await worker.brainPulse(now);
  expect(pulse).toStrictEqual(await direct.brainPulse(now));
  expect(pulse.counts).toMatchObject({ queuedRuns: 1 });
  expect(pulse.recentSettledRuns.map((row) => row.id)).toEqual(["settled"]);
});

it("services dispatch every overview database scan to the injected read port", async () => {
  const reads = {
    brainPulse: vi.fn(worker.brainPulse),
    brainKnowledgeStatus: vi.fn(worker.brainKnowledgeStatus),
    brainKnowledgeBootstrap: vi.fn(worker.brainKnowledgeBootstrap),
    brainBootstrap: vi.fn(worker.brainBootstrap),
  };
  const prepare = vi.spyOn(db, "prepare").mockImplementation(() => {
    throw new Error("main handle must not read");
  });
  const cognition = new CognitionAdminQueryService(
    db,
    undefined,
    { runningIds: () => ["active"], startedAtMs: () => now - 10, bufferedWakes: () => 2 },
    now,
    reads,
  );
  const knowledge = new KnowledgeQueryService(db, reads);
  try {
    await knowledge.statusSnapshot();
    await cognition.knowledgeBootstrapStatus(settings, now);
    await cognition.bootstrapStatus(settings, now);
    expect(prepare).not.toHaveBeenCalled();
    expect(reads.brainKnowledgeStatus).toHaveBeenCalledOnce();
    expect(reads.brainKnowledgeBootstrap).toHaveBeenCalledWith(settings, now, undefined);
    expect(reads.brainBootstrap).toHaveBeenCalledWith(settings, { now, startedAt: now });
  } finally {
    prepare.mockRestore();
    await cognition.close();
  }
});

it("samples active slots after queued IO without losing new or stopped pending work", async () => {
  const snapshot = await worker.brainPulse(now);
  let running = ["active"];
  let resolve: (value: typeof snapshot) => void = () => {};
  const read = vi.fn(
    () =>
      new Promise<typeof snapshot>((done) => {
        resolve = done;
      }),
  );
  const query = new CognitionAdminQueryService(
    db,
    undefined,
    { runningIds: () => running, startedAtMs: () => now - 10, bufferedWakes: () => 2 },
    now,
    { brainPulse: read },
  );
  try {
    const stopped = query.pulse(now);
    running = [];
    resolve(snapshot);
    const queued = await stopped;
    expect(queued.runningRows).toEqual([]);
    expect(queued.counts.queuedRuns).toBe(1);

    const started = query.pulse(now);
    running = ["active"];
    const prepare = vi.spyOn(db, "prepare");
    resolve(snapshot);
    const active = await started;
    expect(active.runningRows.map((row) => row.id)).toEqual(["active"]);
    expect(active.counts).toMatchObject({ queuedRuns: 0, bufferedWakes: 2 });
    expect(prepare).toHaveBeenCalledOnce();
    expect(prepare.mock.calls[0]![0]).toMatch(/WHERE id IN \(\?\)/);
    prepare.mockRestore();
    completeCognitionRun(db, "active", { usage: null, now });
    const settled = query.pulse(now);
    resolve(snapshot);
    expect((await settled).runningRows).toEqual([]);
  } finally {
    await query.close();
  }
});
