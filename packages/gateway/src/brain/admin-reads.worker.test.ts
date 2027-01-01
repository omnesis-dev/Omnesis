// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { upsertDocuments } from "../data/repositories/DocumentRepository.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { Scheduler } from "../scheduler/scheduler.js";
import { IoTaskRunner } from "../scheduler/runners/io.js";
import { ioGateFromScheduler } from "../scheduler/io-ops.js";
import { BRAIN_ADMIN_READS, brainAdminReads, type BrainAdminReads } from "./admin-reads.js";
import { resolveBrainSettings } from "./config.js";
import { CognitionAdminQueryService } from "./cognition-admin-query-service.js";
import { buildKnowledgeDocumentInput } from "./knowledge/mirror.js";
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
  const { node } = saveKnowledgeNode(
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
  upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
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
  expect(Object.keys(BRAIN_ADMIN_READS)).toHaveLength(12);
  const options = { settings: resolveBrainSettings(), tasksEnabled: false };
  const review = await direct.brainKnowledgeReviewInspection(now, options);
  expect(review.root.candidates).toMatchObject([{ id: "example-page" }]);
  expect(await worker.brainKnowledgeReviewInspection(now, options)).toStrictEqual(review);
  expect(await worker.brainKnowledgeRecordInspection("removed", now, options)).toBeNull();
  const index = await new KnowledgeQueryService(db, direct).questionIndex({}, []);
  expect(index.items).toMatchObject([{ id: "example-page", state: "pending" }]);
  expect(await new KnowledgeQueryService(db, worker).questionIndex({}, [])).toStrictEqual(index);
  const checks = await direct.brainKnowledgeAnswerChecks("example-page", now, []);
  expect(checks).toMatchObject({ revision: 1, index: { state: "pending" } });
  expect(await worker.brainKnowledgeAnswerChecks("example-page", now, [])).toStrictEqual(checks);
  expect(await worker.brainKnowledgeDiscoveryState(settings, now)).toStrictEqual(
    await direct.brainKnowledgeDiscoveryState(settings, now),
  );
  const live = await worker.brainPulse(now, true);
  expect(live.counts).not.toHaveProperty("totalRuns");
  expect(live.counts).toMatchObject({ queuedRuns: 1 });
  expect(await worker.brainKnowledgeStatus()).toStrictEqual(await direct.brainKnowledgeStatus());
  expect(await worker.brainKnowledgeInventory(86_400_000, "2026-01-01")).toStrictEqual(
    await direct.brainKnowledgeInventory(86_400_000, "2026-01-01"),
  );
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

it("checks the next claims in the read worker and reports a stale revision to the caller", async () => {
  const id = "example-page";
  const publish = (expectedRevision: number) => {
    const { node } = saveKnowledgeNode(
      db,
      {
        id,
        kind: "wiki",
        title: "Workshop notes",
        markdown: Array.from(
          { length: 17 },
          (_, i) => `<claim id="room-${i}" refs="">Room ${i} needs chairs.</claim>`,
        ).join("\n"),
        inputVersions: {},
        expectedRevision,
      },
      now + expectedRevision,
    );
    upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
  };
  publish(1);
  const query = new KnowledgeQueryService(db, worker);
  const first = await query.answerChecks(id, now + 1, []);
  expect(first.checks).toHaveLength(16);
  const next = await query.answerChecks(id, now + 2, [], first.nextCursor);
  expect(next.checks).toEqual([{ claimId: "room-16", result: "unknown" }]);
  expect(next.nextCursor).toBeUndefined();
  publish(2);
  await expect(query.answerChecks(id, now + 3, [], first.nextCursor)).rejects.toMatchObject({
    code: "STALE_PAGE_CURSOR",
  });
});

it("reads only active maintenance groups and resolves batch inputs and both decision associations", async () => {
  db.exec(`
    INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at)
      VALUES ('batch','active','v1','soon','running',1,1);
    INSERT INTO knowledge_frontier(batch_id,node_id,input_fingerprint,input_versions_json,depth,status)
      VALUES ('batch','example-page','v1','{}',0,'offered'),('batch','source:missing','v2','{}',0,'pending');
    INSERT INTO knowledge_work(id,subject_id,subject_kind,reason,input_revision,input_changed_at,tier,due_at,created_at,updated_at,status,batch_id)
      VALUES ('assigned','example-page','node','review','1',1,'soon',1,1,1,'batched','batch'),
             ('waiting','example-page','node','review','2',2,'soon',2,2,2,'pending',NULL),
             ('past','example-page','node','review','0',0,'soon',0,0,0,'completed',NULL);
    INSERT INTO knowledge_decisions(id,purpose,input_fingerprint,model_id,latency_ms,rubric_version,created_at,batch_id,work_id)
      VALUES ('direct','review','v1','scripted',0,'r',1,'batch',NULL),
             ('linked','review','v1','scripted',0,'r',2,NULL,'assigned'),
             ('both','review','v1','scripted',0,'r',3,'batch','assigned'),
             ('other','review','v1','scripted',0,'r',4,NULL,'past');
  `);
  const query = new KnowledgeQueryService(db, worker);
  const full = await query.statusSnapshot();
  expect(await query.statusSnapshot("maintenance")).toStrictEqual({
    work: full.work.filter((item) => (item as { status: string }).status !== "completed"),
    cascades: full.cascades,
    cueQueue: { pending: 1, truncated: false },
  });
  const batch = await query.batch("batch");
  expect(batch.frontier.map((item) => item.subjectRef?.title)).toEqual([
    "Workshop notes",
    undefined,
  ]);
  expect(batch.decisions.items.map((item) => item.id)).toEqual(["direct", "linked", "both"]);
  await expect(query.batch("unknown")).rejects.toThrow("Knowledge batch not found");
  expect(db.prepare("PRAGMA index_list(knowledge_decisions)").all()).toContainEqual(
    expect.objectContaining({ name: "knowledge_decision_batch", partial: 1 }),
  );
});

it("services dispatch every overview database scan to the injected read port", async () => {
  const reads = {
    brainPulse: vi.fn(worker.brainPulse),
    brainKnowledgeAnswerChecks: vi.fn(worker.brainKnowledgeAnswerChecks),
    brainKnowledgeQuestionIndex: vi.fn(worker.brainKnowledgeQuestionIndex),
    brainKnowledgeReviewInspection: vi.fn(worker.brainKnowledgeReviewInspection),
    brainKnowledgeRecordInspection: vi.fn(worker.brainKnowledgeRecordInspection),
    brainKnowledgeStatus: vi.fn(worker.brainKnowledgeStatus),
    brainKnowledgeBootstrap: vi.fn(worker.brainKnowledgeBootstrap),
    brainKnowledgeInventory: vi.fn(worker.brainKnowledgeInventory),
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
    const options = { settings: resolveBrainSettings(), tasksEnabled: false };
    await knowledge.reviewInspection(now, options);
    expect(reads.brainKnowledgeReviewInspection).toHaveBeenCalledWith(now, options);
    await expect(knowledge.recordInspection("removed", now, options)).rejects.toThrow(
      "Record unavailable",
    );
    expect(reads.brainKnowledgeRecordInspection).toHaveBeenCalledWith("removed", now, options);
    await knowledge.questionIndex({ view: "pending" }, ["excluded"]);
    expect(reads.brainKnowledgeQuestionIndex).toHaveBeenCalledWith(
      expect.objectContaining({ view: "pending" }),
      ["excluded"],
    );
    await knowledge.answerChecks("example-page", now, ["excluded"]);
    expect(reads.brainKnowledgeAnswerChecks).toHaveBeenCalledWith(
      "example-page",
      now,
      ["excluded"],
      undefined,
    );
    await expect(knowledge.answerChecks("missing", now, [])).rejects.toThrow(
      "Knowledge node not found",
    );
    await cognition.knowledgeBootstrapStatus(settings, now);
    const inventory = cognition.knowledgeInventory(settings, now);
    expect(cognition.knowledgeInventory(settings, now + 5)).toBe(inventory);
    const different = cognition.knowledgeInventory(
      { ...settings, excludedSources: ["fixture"] },
      now,
    );
    expect(different).not.toBe(inventory);
    await Promise.all([inventory, different]);
    await cognition.knowledgeInventory(settings, now + 10);
    expect(reads.brainKnowledgeInventory).toHaveBeenCalledTimes(3);
    await cognition.bootstrapStatus(settings, now);
    expect(prepare).not.toHaveBeenCalled();
    expect(reads.brainKnowledgeStatus).toHaveBeenCalledOnce();
    expect(reads.brainKnowledgeBootstrap).toHaveBeenCalledWith(settings, now, undefined, true);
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
