// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * `nearDup.applyBatch` against a real writer worker and an already signed
 * corpus.
 *
 * Every eligible document write queues a near-dup inbox row, and the compute
 * drip hands the writer one batch of a hundred signed documents at a time.
 * Each document's apply starts by deleting its own LSH bucket rows, and that
 * delete read every bucket row of the active algo: with no `sqlite_stat1`, the
 * planner rated `algo_version = ?` on the bucket table's primary key as
 * selective as `doc_id = ?` on its doc index and took the covering key. Each
 * document therefore cost a scan proportional to the whole signed corpus, and
 * one chunk of documents held the writer for many seconds while every other
 * write on the gateway queued behind it.
 *
 * This suite seeds a signed corpus of invented documents, sixteen bucket rows
 * each, and checks what needs a real writer thread: a whole batch lands, and an
 * unrelated write is served ahead of the rest of a batch, both at a higher
 * priority and at the batch's own. It asserts order, never elapsed time: a
 * call's wall time also covers the commit's fsync and the hand-off between
 * threads, which belong to the host. `NearDupWriterOps.test.ts` holds what keeps
 * a call short: every statement seeks an index, a chunk closes on its row
 * budget, and a call stops once its time slice is spent.
 * `OMNESIS_NEAR_DUP_BACKLOG_DOCS` sizes the corpus for a bench run.
 */

import { existsSync, unlinkSync } from "node:fs";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { runWithPriority } from "../priority.js";
import { setActiveAlgoVersion } from "../near-dupes/meta.js";
import { sqlitePerformanceDatabasePath } from "../../test/sqlite-performance-temp.js";
import { Scheduler } from "./scheduler.js";
import { WriterTaskRunner } from "./runners/writer.js";
import { writeGateFromScheduler } from "./write-ops.js";
import type { NearDupApplyBatch } from "../near-dupes/types.js";
import type { WriteGate } from "../write-gate.js";
import type { SyncCursor } from "@omnesis/source-sdk";

const WORKER_URL = new URL("../workers/writer-worker.ts", import.meta.url);
const LOADER_URL = new URL("../workers/register-tsx.mjs", import.meta.url).href;

/** Signed documents already in the corpus. */
const SIGNED_DOCS = Number(process.env.OMNESIS_NEAR_DUP_BACKLOG_DOCS ?? 5_000);
const BANDS = 16;
/** One compute batch, as `computeBatchSize` sizes it. */
const BATCH_DOCS = 100;
const BATCHES = 4;
/** Near-duplicate edges of one heavily duplicated document. */
const HEAVY_EDGES = 127;
const ALGO = "synth-algo-v1";

const CURSOR: SyncCursor = {
  type: "incremental",
  lastSyncTime: "2026-01-05T09:00:00.000Z",
} as SyncCursor;

const corpusId = (i: number): string => `synth-drive-file-${i.toString(36).padStart(6, "0")}`;
const newId = (batch: number, i: number): string =>
  `synth-drive-new-${batch}-${i.toString().padStart(3, "0")}`;
const bucketHash = (doc: number, band: number): number =>
  (Math.imul(doc + 1, 2654435761) ^ Math.imul(band + 1, 40503)) | 0;

function cleanupDb(path: string): void {
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    if (existsSync(path + suffix)) unlinkSync(path + suffix);
}

function insertDocStatement(db: Database.Database): Database.Statement {
  return db.prepare(
    `INSERT INTO documents (id, provider_id, source_id, external_id, title, content,
        content_hash, metadata, source_created_at, source_updated_at, ingested_at, updated_at)
     VALUES (?, 'synth', 'synth-drive', ?, ?, '', ?, '{"documentType":"document"}',
       '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
  );
}

/** Seed with a plain handle and close it before the writer opens the file. */
function seedCorpus(path: string): void {
  const db = createFreshTestDatabase(path) as unknown as Database.Database;
  try {
    setActiveAlgoVersion(db as never, ALGO);
    const insertDoc = insertDocStatement(db);
    const insertSig = db.prepare(
      `INSERT INTO near_dup_signatures (doc_id, algo_version, signature, shingle_count, computed_at)
       VALUES (?, ?, ?, 40, 0)`,
    );
    const insertBucket = db.prepare(
      `INSERT INTO near_dup_lsh_buckets (algo_version, band_idx, bucket_hash, doc_id) VALUES (?, ?, ?, ?)`,
    );
    const insertEdge = db.prepare(
      `INSERT INTO near_dup_edges (doc_a, doc_b, algo_version, jaccard, pair_unique_df2,
         pair_unique_df5, containment_min, gate_family, computed_at)
       VALUES (?, ?, ?, 0.9, 3, 6, 0.96, 'file-like', 0)`,
    );
    const signature = Buffer.alloc(64, 7);
    db.transaction(() => {
      for (let i = 0; i < SIGNED_DOCS; i++) {
        const id = corpusId(i);
        insertDoc.run(id, id, `Quarterly report draft ${i}`, `ch-${i}`);
        insertSig.run(id, ALGO, signature);
        for (let b = 0; b < BANDS; b++) insertBucket.run(ALGO, b, bucketHash(i, b), id);
        if (i % 7 === 1) insertEdge.run(corpusId(i - 1), id, ALGO);
      }
      for (let n = 0; n < BATCHES; n++) {
        for (let i = 0; i < BATCH_DOCS; i++) {
          const id = newId(n, i);
          insertDoc.run(id, id, `Planning notes ${n}-${i}`, `ch-new-${n}-${i}`);
        }
      }
    })();
  } finally {
    db.close();
  }
}

/**
 * One compute batch of newly ingested files: each signed into sixteen
 * buckets, most matching a few corpus documents and one matching many.
 */
function makeBatch(n: number, inboxIds: number[]): NearDupApplyBatch {
  const batch: NearDupApplyBatch = {
    algoVersion: ALGO,
    processedInboxIds: inboxIds,
    signatureDeletes: [],
    signatures: [],
    bucketRows: [],
    edgeUpserts: [],
    edgeDeletes: [],
  };
  for (let i = 0; i < BATCH_DOCS; i++) {
    const docId = newId(n, i);
    batch.signatureDeletes.push(docId);
    batch.signatures.push({
      docId,
      algoVersion: ALGO,
      signature: Buffer.alloc(64, i),
      shingleCount: 40,
    });
    for (let b = 0; b < BANDS; b++) {
      batch.bucketRows.push({
        algoVersion: ALGO,
        bandIdx: b,
        bucketHash: bucketHash(SIGNED_DOCS + n * BATCH_DOCS + i, b),
        docId,
      });
    }
    const matches = i === 0 ? HEAVY_EDGES : 3;
    for (let m = 0; m < matches; m++) {
      const other = corpusId((n * 9973 + i * 131 + m * 17) % SIGNED_DOCS);
      const [docA, docB] = other < docId ? [other, docId] : [docId, other];
      batch.edgeUpserts.push({
        docA,
        docB,
        algoVersion: ALGO,
        jaccard: 0.88,
        pairUniqueDf2: 4,
        pairUniqueDf5: 7,
        containmentMin: 0.97,
        gateFamily: "file-like",
      });
    }
  }
  return batch;
}

describe("nearDup.applyBatch on the writer against a signed corpus", () => {
  let dbPath: string;
  let scheduler: Scheduler;
  let writer: WriterTaskRunner;
  let gate: WriteGate;
  let read: Database.Database;
  let nextBatch = 0;

  beforeAll(async () => {
    dbPath = sqlitePerformanceDatabasePath();
    seedCorpus(dbPath);
    scheduler = new Scheduler({ enablePreemption: true });
    writer = new WriterTaskRunner({
      gatewayDbPath: dbPath,
      journalMode: "WAL",
      heartbeatIntervalMs: 1_000,
      heartbeatWarnGapMs: 10_000,
      workerUrl: WORKER_URL,
      workerExecArgv: ["--import", LOADER_URL],
    });
    scheduler.registerRunner(writer);
    await scheduler.start();
    gate = writeGateFromScheduler(scheduler);
    read = new Database(dbPath, { readonly: true });
  }, 600_000);

  afterAll(async () => {
    read?.close();
    await scheduler?.dispose();
    cleanupDb(dbPath);
  });

  async function enqueueBatch(): Promise<NearDupApplyBatch> {
    const n = nextBatch++;
    const ids = Array.from({ length: BATCH_DOCS }, (_, i) => newId(n, i));
    await runWithPriority("background", () => gate.enqueueNearDupInbox(ids, "insert"));
    const placeholders = ids.map(() => "?").join(",");
    const inboxIds = read
      .prepare<string[], { id: number }>(
        `SELECT id FROM near_dup_inbox WHERE doc_id IN (${placeholders}) ORDER BY id`,
      )
      .all(...ids)
      .map((r) => r.id);
    expect(inboxIds).toHaveLength(BATCH_DOCS);
    return makeBatch(n, inboxIds);
  }

  function apply(batch: NearDupApplyBatch) {
    return runWithPriority("background", () => gate.applyNearDupBatch(batch));
  }

  function count(sql: string, ...args: string[]): number {
    return read.prepare<string[], { n: number }>(sql).get(...args)!.n;
  }

  function applyHolds() {
    const stats = scheduler.snapshot(600).perTask.find((t) => t.name === "nearDup.applyBatch");
    expect(stats?.count).toBeGreaterThan(0);
    return stats!;
  }

  test("a whole batch lands", async () => {
    for (let k = 0; k < BATCHES - 2; k++) {
      const batch = await enqueueBatch();
      const started = performance.now();
      const result = await apply(batch);
      const tookMs = performance.now() - started;
      expect(result.signaturesUpserted).toBe(BATCH_DOCS);
      expect(result.bucketsUpserted).toBe(BATCH_DOCS * BANDS);
      expect(result.edgesUpserted).toBe(batch.edgeUpserts.length);
      expect(result.inboxConsumed).toBe(BATCH_DOCS);
      process.stdout.write(
        `[near-dup bench] corpus=${SIGNED_DOCS} batch=${BATCH_DOCS} wall=${tookMs.toFixed(0)}ms maxHold=${applyHolds().max.toFixed(0)}ms\n`,
      );
    }
    expect(
      count("SELECT COUNT(*) AS n FROM near_dup_lsh_buckets WHERE algo_version = ?", ALGO),
    ).toBe((SIGNED_DOCS + (BATCHES - 2) * BATCH_DOCS) * BANDS);
  }, 600_000);

  test.each(["user", "background"] as const)(
    "a %s write queued behind a batch is served before the batch's next call",
    async (priority) => {
      const batch = await enqueueBatch();
      const release = Promise.withResolvers<void>();
      const exec = writer.exec.bind(writer);
      const calls: string[] = [];
      const spy = vi.spyOn(writer, "exec").mockImplementation(async (task, args, ctx) => {
        calls.push(task.name);
        if (calls.length === 1) await release.promise;
        return exec(task, args, ctx);
      });
      let applying: ReturnType<typeof apply> | undefined;
      let pressure: boolean | Promise<boolean> | undefined;
      try {
        applying = apply(batch);
        expect(calls).toEqual(["nearDup.applyBatch"]);
        pressure = runWithPriority(priority, () =>
          gate.setSyncState(`synth-pressure-${priority}`, CURSOR, undefined),
        );
        // Only a higher-priority write interrupts the call it waits behind; one
        // at the batch's own priority waits for that call's time slice.
        expect(scheduler.getPreemptBuffer("writer")?.isRequested()).toBe(priority === "user");
        release.resolve();
        expect(await pressure).toBe(true);
        expect((await applying).inboxConsumed).toBe(BATCH_DOCS);
        expect(calls.slice(0, 2)).toEqual(["nearDup.applyBatch", "db.setSyncState"]);
        // The interrupted batch stopped and took a later call to finish.
        if (priority === "user") expect(calls.slice(2)).toContain("nearDup.applyBatch");
      } finally {
        release.resolve();
        await Promise.allSettled([applying, pressure]);
        spy.mockRestore();
      }
    },
    600_000,
  );
});
