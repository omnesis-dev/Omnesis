// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Benchmark for the near-duplicate sweep's stale-algo pass
 * (`algoSweepStep`, the `nearDup.algoSweepStep` writer op), on a large,
 * encrypted, invented store.
 *
 *   npx tsx scripts/bench-near-dup-algo-sweep.mts build   <dir> [docs=174000] [edges=60000]
 *   npx tsx scripts/bench-near-dup-algo-sweep.mts measure <dir> [runs=5] [stale=20000]
 *
 * `build` creates `<dir>/omnesis.db` with the full gateway schema, keyed like
 * a production store, and fills the near-duplicate tables for the active algo
 * version: one signature and sixteen LSH bucket rows per document, and
 * `edges` edge rows. Document rows themselves are not written (foreign keys
 * are off while building), so the file holds only what the pass reads.
 *
 * `measure` opens the store the way the gateway does and reports, per run:
 *
 * - `steady`: one call on a fresh handle (`coldMs`) and four more on the same
 *   handle (`warmMs`), with every row belonging to the active version. This
 *   is the pass's normal state: nothing to retire.
 * - `stale`: `stale` rows per table copied under a version sorting below the
 *   active one and as many above it, then calls until the pass reports done.
 *   `holdMs` is each call's duration, which is how long it holds the writer.
 *   The copied rows are gone again at the end, so runs can repeat.
 * - `preempted`: the stale case with a yield requested throughout. Each call
 *   then stops after one delete, so `holdMs` is the longest a write waiting
 *   behind the pass sits there. (The writer passes the token to the op.)
 *
 * Every call runs on the measuring thread exactly as the writer worker runs
 * the op, so its duration is the writer hold time. It prints the plan of each
 * delete the pass issues. The first `measure` after switching code also
 * times opening the store, which includes any index the schema setup adds.
 *
 * Never point it at a live config directory; it writes the store it measures.
 */

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import { createDatabase } from "../packages/gateway/src/db.js";
import { algoSweepStep } from "../packages/gateway/src/near-dupes/NearDupWriterOps.js";
import { DEFAULT_NEAR_DUP_CONFIG } from "../packages/gateway/src/near-dupes/config.js";
import { PreemptBuffer, PreemptToken } from "../packages/gateway/src/scheduler/preempt.js";
import type { Db } from "../packages/gateway/src/data/types.js";

const [mode, dir, arg1, arg2] = process.argv.slice(2);
if ((mode !== "build" && mode !== "measure") || !dir) {
  console.error("usage: bench-near-dup-algo-sweep.mts build|measure <dir> [args]");
  process.exit(2);
}
const dbPath = join(dir, "omnesis.db");
const keyPath = join(dir, "key.hex");
const config = DEFAULT_NEAR_DUP_CONFIG;
const ACTIVE = config.algorithm.algoVersion;
// Printable ASCII bounds: '!' sorts before and '~' after any version string
// made of letters, digits and punctuation, so both sides of the active one
// are exercised.
const STALE_BELOW = "!stale-below";
const STALE_ABOVE = "~stale-above";
if (!(STALE_BELOW < ACTIVE && ACTIVE < STALE_ABOVE)) {
  throw new Error(`stale versions must straddle the active version ${ACTIVE}`);
}

const TABLES = ["near_dup_signatures", "near_dup_lsh_buckets", "near_dup_edges"] as const;

const docId = (i: number): string =>
  `doc-${i.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;

function open(key: Buffer): Db {
  return createDatabase(dbPath, { encryptionKey: key });
}

function build(): void {
  const docs = Number(arg1 ?? 174_000);
  const edges = Number(arg2 ?? 60_000);
  if (existsSync(dbPath)) throw new Error(`${dbPath} exists; use a fresh directory`);
  mkdirSync(dir, { recursive: true });
  const key = randomBytes(32);
  writeFileSync(keyPath, key.toString("hex"));
  const db = open(key);
  db.exec("PRAGMA foreign_keys = OFF");
  const signature = Buffer.alloc(512, 7);
  const sig = db.prepare(
    `INSERT INTO near_dup_signatures (doc_id, algo_version, signature, shingle_count, computed_at)
     VALUES (?, ?, ?, 300, 0)`,
  );
  const bucket = db.prepare(
    `INSERT OR IGNORE INTO near_dup_lsh_buckets (algo_version, band_idx, bucket_hash, doc_id)
     VALUES (?, ?, ?, ?)`,
  );
  const edge = db.prepare(
    `INSERT OR IGNORE INTO near_dup_edges (doc_a, doc_b, algo_version, jaccard, pair_unique_df2,
       pair_unique_df5, containment_min, gate_family, computed_at)
     VALUES (?, ?, ?, 0.9, 5, 5, 0.9, 'example', 0)`,
  );
  for (let start = 0; start < docs; start += 5_000) {
    db.transaction(() => {
      for (let i = start; i < Math.min(docs, start + 5_000); i += 1) {
        sig.run(docId(i), ACTIVE, signature);
        for (let band = 0; band < 16; band += 1) {
          bucket.run(ACTIVE, band, (i * 2_654_435_761 + band * 97) % 2_147_483_647, docId(i));
        }
      }
    })();
  }
  db.transaction(() => {
    for (let e = 0; e < edges; e += 1) {
      const a = (e * 7) % docs;
      const b = (a + 1 + (e % 50)) % docs;
      if (a !== b) edge.run(docId(Math.min(a, b)), docId(Math.max(a, b)), ACTIVE);
    }
  })();
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  console.log(JSON.stringify({ docs, edges }));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

const round = (ms: number): number => Math.round(ms * 100) / 100;

/** Copy `n` active rows of each table under the two stale versions. */
function seedStale(db: Db, n: number): number {
  // The store holds no document rows (see `build`).
  db.exec("PRAGMA foreign_keys = OFF");
  let rows = 0;
  db.transaction(() => {
    for (const version of [STALE_BELOW, STALE_ABOVE]) {
      rows += db
        .prepare(
          `INSERT INTO near_dup_signatures (doc_id, algo_version, signature, shingle_count, computed_at)
           SELECT doc_id, ?, signature, shingle_count, computed_at
             FROM near_dup_signatures WHERE algo_version = ? LIMIT ?`,
        )
        .run(version, ACTIVE, n).changes;
      rows += db
        .prepare(
          `INSERT INTO near_dup_lsh_buckets (algo_version, band_idx, bucket_hash, doc_id)
           SELECT ?, band_idx, bucket_hash, doc_id
             FROM near_dup_lsh_buckets WHERE algo_version = ? LIMIT ?`,
        )
        .run(version, ACTIVE, n).changes;
      rows += db
        .prepare(
          `INSERT INTO near_dup_edges (doc_a, doc_b, algo_version, jaccard, pair_unique_df2,
             pair_unique_df5, containment_min, gate_family, computed_at)
           SELECT doc_a, doc_b, ?, jaccard, pair_unique_df2, pair_unique_df5, containment_min,
                  gate_family, computed_at
             FROM near_dup_edges WHERE algo_version = ? LIMIT ?`,
        )
        .run(version, ACTIVE, n).changes;
      rows += db
        .prepare(
          `WITH RECURSIVE series(value) AS (
             SELECT 1 UNION ALL SELECT value + 1 FROM series WHERE value < ?
           )
           INSERT INTO near_dup_df (algo_version, generation, shingle, df)
           SELECT ?, 0, 'shingle-' || value, 2 FROM series`,
        )
        .run(n, version).changes;
    }
  })();
  return rows;
}

function printPlans(db: Db): void {
  // The statements the pass prepares, captured by wrapping `prepare` for one
  // call on an unchanged store.
  const seen = new Set<string>();
  const prepare = db.prepare.bind(db);
  (db as { prepare: Db["prepare"] }).prepare = ((sql: string) => {
    if (/^\s*DELETE/i.test(sql)) seen.add(sql);
    return prepare(sql);
  }) as Db["prepare"];
  algoSweepStep(db, config);
  (db as { prepare: Db["prepare"] }).prepare = prepare;
  for (const sql of seen) {
    const placeholders = (sql.match(/\?/g) ?? []).length;
    const args = Array.from({ length: placeholders }, (_, i) =>
      i === placeholders - 1 ? 5_000 : ACTIVE,
    );
    const plan = prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...args)
      .map((row) => (row as { detail: string }).detail);
    console.log(JSON.stringify({ sql: sql.replace(/\s+/g, " ").trim(), plan }));
  }
}

function measure(): void {
  const runs = Number(arg1 ?? 5);
  const stale = Number(arg2 ?? 20_000);
  const key = Buffer.from(readFileSync(keyPath, "utf8").trim(), "hex");

  const openStart = performance.now();
  const first = open(key);
  const openMs = performance.now() - openStart;
  const counts = Object.fromEntries(
    TABLES.map((t) => [
      t,
      (first.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n,
    ]),
  );
  console.log(JSON.stringify({ openMs: Math.round(openMs), counts }));
  printPlans(first);
  first.close();

  const cold: number[] = [];
  const warm: number[] = [];
  for (let run = 0; run < runs; run += 1) {
    const db = open(key);
    for (let call = 0; call < 5; call += 1) {
      const t = performance.now();
      const { cleared } = algoSweepStep(db, config);
      const ms = performance.now() - t;
      if (cleared !== 0) throw new Error(`steady state cleared ${cleared} rows`);
      (call === 0 ? cold : warm).push(ms);
    }
    db.close();
  }
  console.log(
    JSON.stringify({
      steady: {
        coldMs: { median: round(median(cold)), worst: round(Math.max(...cold)) },
        warmMs: { median: round(median(warm)), worst: round(Math.max(...warm)) },
      },
    }),
  );

  const holds: number[] = [];
  const totals: number[] = [];
  const callCounts: number[] = [];
  for (let run = 0; run < runs; run += 1) {
    const db = open(key);
    const seeded = seedStale(db, stale);
    let clearedTotal = 0;
    let calls = 0;
    let total = 0;
    for (;;) {
      const t = performance.now();
      const { cleared, done } = algoSweepStep(db, config);
      const ms = performance.now() - t;
      calls += 1;
      clearedTotal += cleared;
      total += ms;
      if (done) break;
      holds.push(ms);
    }
    if (clearedTotal !== seeded) {
      throw new Error(`seeded ${seeded} stale rows, the pass cleared ${clearedTotal}`);
    }
    totals.push(total);
    callCounts.push(calls);
    db.close();
  }
  console.log(
    JSON.stringify({
      stale: {
        rowsPerRun: stale * 2 * 4,
        callsPerRun: median(callCounts),
        holdMsPerCall: { median: round(median(holds)), worst: round(Math.max(...holds)) },
        totalMsPerRun: { median: round(median(totals)), worst: round(Math.max(...totals)) },
      },
    }),
  );
  measurePreempted(key, runs, stale);
}

/**
 * The stale case again with a yield requested throughout, as when a write is
 * always waiting: each call stops after its first delete that removed rows,
 * so a call's duration is the longest a waiting write sits behind the pass.
 */
function measurePreempted(key: Buffer, runs: number, stale: number): void {
  const buffer = new PreemptBuffer();
  buffer.requestYield();
  const token = new PreemptToken(buffer.share());
  const holds: number[] = [];
  for (let run = 0; run < runs; run += 1) {
    const db = open(key);
    const seeded = seedStale(db, stale);
    let clearedTotal = 0;
    for (;;) {
      const t = performance.now();
      const { cleared, done } = algoSweepStep(db, config, { token });
      const ms = performance.now() - t;
      clearedTotal += cleared;
      if (done) break;
      holds.push(ms);
    }
    if (clearedTotal !== seeded) {
      throw new Error(`seeded ${seeded} stale rows, the pass cleared ${clearedTotal}`);
    }
    db.close();
  }
  console.log(
    JSON.stringify({
      preempted: {
        holdMsPerCall: { median: round(median(holds)), worst: round(Math.max(...holds)) },
      },
    }),
  );
}

if (mode === "build") build();
else measure();
