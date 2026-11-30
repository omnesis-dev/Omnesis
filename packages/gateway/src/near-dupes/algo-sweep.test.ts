// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { runSchemaSetup } from "../data/schema.js";
import { runMigrations } from "../data/migrations.js";
import { DEFAULT_NEAR_DUP_CONFIG, type ResolvedNearDupConfig } from "./config.js";
import { setActiveAlgoVersion } from "./meta.js";
import { algoSweepStep } from "./NearDupWriterOps.js";
import type { Db } from "../data/types.js";

/**
 * The stale-algo pass of the near-duplicate sweep, end to end on the real
 * schema.
 *
 * The active version sorts between the stale ones on purpose: `algo_version`
 * is a string, so a version left by a bump can sort on either side of the
 * active one, and the pass has to find both.
 */

const ACTIVE = "m-active";
const BELOW = "a-older";
const ABOVE = "z-newer";

const TABLES = [
  "near_dup_signatures",
  "near_dup_lsh_buckets",
  "near_dup_edges",
  "near_dup_df",
] as const;
type Table = (typeof TABLES)[number];

/** Rows to seed per table, per algo version. */
type Fixture = Partial<Record<Table, Partial<Record<string, number>>>>;

let dir: string;
let db: Db;

function open(): Db {
  const handle = new Database(join(dir, "omnesis.db")) as unknown as Db;
  handle.exec("PRAGMA journal_mode = WAL");
  return handle;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-near-dup-algo-sweep-"));
  db = open();
  runSchemaSetup(db);
  runMigrations(db);
  setActiveAlgoVersion(db, ACTIVE);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function config(chunk: number): ResolvedNearDupConfig {
  return {
    ...DEFAULT_NEAR_DUP_CONFIG,
    algorithm: { ...DEFAULT_NEAR_DUP_CONFIG.algorithm, algoVersion: ACTIVE },
    scheduler: { ...DEFAULT_NEAR_DUP_CONFIG.scheduler, algoSweepChunkSize: chunk },
  };
}

const docId = (i: number): string => `doc-${String(i).padStart(6, "0")}`;

function seed(fixture: Fixture): void {
  const counts = Object.values(fixture).flatMap((perAlgo) => Object.values(perAlgo ?? {}));
  const docs = Math.max(0, ...counts.map((n) => n ?? 0)) + 2;
  const doc = db.prepare(
    `INSERT INTO documents (id, provider_id, source_id, external_id, title, content,
        content_hash, metadata, source_created_at, source_updated_at, ingested_at, updated_at)
     VALUES (?, 'p', ?, ?, 'Example note', 'example body', ?, '{"documentType":"note"}',
             '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z',
             '2025-01-01T00:00:00Z')`,
  );
  const insert: Record<Table, (algo: string, i: number) => void> = {
    near_dup_signatures: (algo, i) =>
      db
        .prepare(
          `INSERT INTO near_dup_signatures (doc_id, algo_version, signature, shingle_count, computed_at)
           VALUES (?, ?, X'00', 1, 0)`,
        )
        .run(docId(i), algo),
    near_dup_lsh_buckets: (algo, i) =>
      db
        .prepare(
          `INSERT INTO near_dup_lsh_buckets (algo_version, band_idx, bucket_hash, doc_id)
           VALUES (?, ?, ?, ?)`,
        )
        .run(algo, i % 8, i, docId(i)),
    near_dup_edges: (algo, i) =>
      db
        .prepare(
          `INSERT INTO near_dup_edges (doc_a, doc_b, algo_version, jaccard, pair_unique_df2,
             pair_unique_df5, containment_min, gate_family, computed_at)
           VALUES (?, ?, ?, 0.9, 1, 1, 0.9, 'example', 0)`,
        )
        .run(docId(i), docId(i + 1), algo),
    near_dup_df: (algo, i) =>
      db
        .prepare(
          `INSERT INTO near_dup_df (algo_version, generation, shingle, df) VALUES (?, 0, ?, 1)`,
        )
        .run(algo, `shingle-${i}`),
  };
  db.transaction(() => {
    for (let i = 0; i < docs; i += 1) doc.run(docId(i), `src:${i}`, `ext-${i}`, `hash-${i}`);
    for (const table of TABLES) {
      for (const [algo, n] of Object.entries(fixture[table] ?? {})) {
        for (let i = 0; i < (n ?? 0); i += 1) insert[table](algo, i);
      }
    }
  })();
}

/** Rows per table, per algo version, in a stable order. */
function rowsLeft(): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const table of TABLES) {
    const rows = db
      .prepare<[], { algo_version: string; n: number }>(
        `SELECT algo_version, COUNT(*) AS n FROM ${table} GROUP BY algo_version ORDER BY algo_version`,
      )
      .all();
    out[table] = Object.fromEntries(rows.map((r) => [r.algo_version, r.n]));
  }
  return out;
}

/** Rows of any non-active version left in each table. */
function staleLeft(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const table of TABLES) {
    out[table] =
      db
        .prepare<[string], { n: number }>(
          `SELECT COUNT(*) AS n FROM ${table} WHERE algo_version <> ?`,
        )
        .get(ACTIVE)?.n ?? 0;
  }
  return out;
}

interface Trace {
  /** Each call's result, with the stale rows each table still held after it. */
  calls: Array<{ cleared: number; done: boolean; staleLeft: Record<string, number> }>;
  final: Record<string, Record<string, number>>;
}

/** Call the pass the way the periodic task does, until it reports done. */
function sweepToDone(chunk: number): Trace {
  const calls: Trace["calls"] = [];
  for (let i = 0; i < 50; i += 1) {
    const { cleared, done } = algoSweepStep(db, config(chunk));
    calls.push({ cleared, done, staleLeft: staleLeft() });
    if (done) break;
  }
  return { calls, final: rowsLeft() };
}

/**
 * Parity with the pass as it read the tables before it seeked them: the
 * snapshots below were recorded from that implementation on these same
 * fixtures. A call's `cleared`, its `done`, and the stale rows each table
 * holds after it must match call for call, and the final tables must match
 * row count for row count. Which stale rows a partial chunk takes first is
 * not part of the contract and is not compared.
 */
describe("algoSweepStep parity", () => {
  test("empty tables", () => {
    expect(sweepToDone(5_000)).toMatchInlineSnapshot(`
      {
        "calls": [
          {
            "cleared": 0,
            "done": true,
            "staleLeft": {
              "near_dup_df": 0,
              "near_dup_edges": 0,
              "near_dup_lsh_buckets": 0,
              "near_dup_signatures": 0,
            },
          },
        ],
        "final": {
          "near_dup_df": {},
          "near_dup_edges": {},
          "near_dup_lsh_buckets": {},
          "near_dup_signatures": {},
        },
      }
    `);
  });

  test("small: a few stale rows below the active version in every table", () => {
    const perAlgo = { [BELOW]: 3, [ACTIVE]: 3 };
    seed({
      near_dup_signatures: perAlgo,
      near_dup_lsh_buckets: perAlgo,
      near_dup_edges: perAlgo,
      near_dup_df: perAlgo,
    });
    expect(sweepToDone(5_000)).toMatchInlineSnapshot(`
      {
        "calls": [
          {
            "cleared": 12,
            "done": false,
            "staleLeft": {
              "near_dup_df": 0,
              "near_dup_edges": 0,
              "near_dup_lsh_buckets": 0,
              "near_dup_signatures": 0,
            },
          },
          {
            "cleared": 0,
            "done": true,
            "staleLeft": {
              "near_dup_df": 0,
              "near_dup_edges": 0,
              "near_dup_lsh_buckets": 0,
              "near_dup_signatures": 0,
            },
          },
        ],
        "final": {
          "near_dup_df": {
            "m-active": 3,
          },
          "near_dup_edges": {
            "m-active": 3,
          },
          "near_dup_lsh_buckets": {
            "m-active": 3,
          },
          "near_dup_signatures": {
            "m-active": 3,
          },
        },
      }
    `);
  });

  test("large: several chunks per table", () => {
    seed({
      near_dup_signatures: { [BELOW]: 1_200, [ACTIVE]: 300 },
      near_dup_lsh_buckets: { [BELOW]: 2_500, [ACTIVE]: 400 },
      near_dup_edges: { [BELOW]: 700, [ACTIVE]: 200 },
      near_dup_df: { [BELOW]: 1_800, [ACTIVE]: 500 },
    });
    expect(sweepToDone(500)).toMatchInlineSnapshot(`
      {
        "calls": [
          {
            "cleared": 2000,
            "done": false,
            "staleLeft": {
              "near_dup_df": 1300,
              "near_dup_edges": 200,
              "near_dup_lsh_buckets": 2000,
              "near_dup_signatures": 700,
            },
          },
          {
            "cleared": 1700,
            "done": false,
            "staleLeft": {
              "near_dup_df": 800,
              "near_dup_edges": 0,
              "near_dup_lsh_buckets": 1500,
              "near_dup_signatures": 200,
            },
          },
          {
            "cleared": 1200,
            "done": false,
            "staleLeft": {
              "near_dup_df": 300,
              "near_dup_edges": 0,
              "near_dup_lsh_buckets": 1000,
              "near_dup_signatures": 0,
            },
          },
          {
            "cleared": 800,
            "done": false,
            "staleLeft": {
              "near_dup_df": 0,
              "near_dup_edges": 0,
              "near_dup_lsh_buckets": 500,
              "near_dup_signatures": 0,
            },
          },
          {
            "cleared": 500,
            "done": false,
            "staleLeft": {
              "near_dup_df": 0,
              "near_dup_edges": 0,
              "near_dup_lsh_buckets": 0,
              "near_dup_signatures": 0,
            },
          },
          {
            "cleared": 0,
            "done": true,
            "staleLeft": {
              "near_dup_df": 0,
              "near_dup_edges": 0,
              "near_dup_lsh_buckets": 0,
              "near_dup_signatures": 0,
            },
          },
        ],
        "final": {
          "near_dup_df": {
            "m-active": 500,
          },
          "near_dup_edges": {
            "m-active": 200,
          },
          "near_dup_lsh_buckets": {
            "m-active": 400,
          },
          "near_dup_signatures": {
            "m-active": 300,
          },
        },
      }
    `);
  });

  test("stale rows only below the active version", () => {
    const perAlgo = { [BELOW]: 40, [ACTIVE]: 10 };
    seed({
      near_dup_signatures: perAlgo,
      near_dup_lsh_buckets: perAlgo,
      near_dup_edges: perAlgo,
      near_dup_df: perAlgo,
    });
    expect(sweepToDone(25)).toMatchInlineSnapshot(`
      {
        "calls": [
          {
            "cleared": 100,
            "done": false,
            "staleLeft": {
              "near_dup_df": 15,
              "near_dup_edges": 15,
              "near_dup_lsh_buckets": 15,
              "near_dup_signatures": 15,
            },
          },
          {
            "cleared": 60,
            "done": false,
            "staleLeft": {
              "near_dup_df": 0,
              "near_dup_edges": 0,
              "near_dup_lsh_buckets": 0,
              "near_dup_signatures": 0,
            },
          },
          {
            "cleared": 0,
            "done": true,
            "staleLeft": {
              "near_dup_df": 0,
              "near_dup_edges": 0,
              "near_dup_lsh_buckets": 0,
              "near_dup_signatures": 0,
            },
          },
        ],
        "final": {
          "near_dup_df": {
            "m-active": 10,
          },
          "near_dup_edges": {
            "m-active": 10,
          },
          "near_dup_lsh_buckets": {
            "m-active": 10,
          },
          "near_dup_signatures": {
            "m-active": 10,
          },
        },
      }
    `);
  });

  test("stale rows only above the active version", () => {
    const perAlgo = { [ABOVE]: 40, [ACTIVE]: 10 };
    seed({
      near_dup_signatures: perAlgo,
      near_dup_lsh_buckets: perAlgo,
      near_dup_edges: perAlgo,
      near_dup_df: perAlgo,
    });
    expect(sweepToDone(25)).toMatchInlineSnapshot(`
      {
        "calls": [
          {
            "cleared": 100,
            "done": false,
            "staleLeft": {
              "near_dup_df": 15,
              "near_dup_edges": 15,
              "near_dup_lsh_buckets": 15,
              "near_dup_signatures": 15,
            },
          },
          {
            "cleared": 60,
            "done": false,
            "staleLeft": {
              "near_dup_df": 0,
              "near_dup_edges": 0,
              "near_dup_lsh_buckets": 0,
              "near_dup_signatures": 0,
            },
          },
          {
            "cleared": 0,
            "done": true,
            "staleLeft": {
              "near_dup_df": 0,
              "near_dup_edges": 0,
              "near_dup_lsh_buckets": 0,
              "near_dup_signatures": 0,
            },
          },
        ],
        "final": {
          "near_dup_df": {
            "m-active": 10,
          },
          "near_dup_edges": {
            "m-active": 10,
          },
          "near_dup_lsh_buckets": {
            "m-active": 10,
          },
          "near_dup_signatures": {
            "m-active": 10,
          },
        },
      }
    `);
  });

  test("mixed across tables, with chunks that straddle the active version", () => {
    seed({
      near_dup_signatures: { [BELOW]: 30, [ACTIVE]: 5 },
      near_dup_lsh_buckets: { [ABOVE]: 50, [ACTIVE]: 5 },
      near_dup_edges: { [BELOW]: 30, [ACTIVE]: 5, [ABOVE]: 30 },
      near_dup_df: { [BELOW]: 15, [ACTIVE]: 5, [ABOVE]: 45 },
    });
    expect(sweepToDone(40)).toMatchInlineSnapshot(`
      {
        "calls": [
          {
            "cleared": 150,
            "done": false,
            "staleLeft": {
              "near_dup_df": 20,
              "near_dup_edges": 20,
              "near_dup_lsh_buckets": 10,
              "near_dup_signatures": 0,
            },
          },
          {
            "cleared": 50,
            "done": false,
            "staleLeft": {
              "near_dup_df": 0,
              "near_dup_edges": 0,
              "near_dup_lsh_buckets": 0,
              "near_dup_signatures": 0,
            },
          },
          {
            "cleared": 0,
            "done": true,
            "staleLeft": {
              "near_dup_df": 0,
              "near_dup_edges": 0,
              "near_dup_lsh_buckets": 0,
              "near_dup_signatures": 0,
            },
          },
        ],
        "final": {
          "near_dup_df": {
            "m-active": 5,
          },
          "near_dup_edges": {
            "m-active": 5,
          },
          "near_dup_lsh_buckets": {
            "m-active": 5,
          },
          "near_dup_signatures": {
            "m-active": 5,
          },
        },
      }
    `);
  });

  test("only the active version: nothing to do", () => {
    const perAlgo = { [ACTIVE]: 20 };
    seed({
      near_dup_signatures: perAlgo,
      near_dup_lsh_buckets: perAlgo,
      near_dup_edges: perAlgo,
      near_dup_df: perAlgo,
    });
    expect(sweepToDone(5_000)).toMatchInlineSnapshot(`
      {
        "calls": [
          {
            "cleared": 0,
            "done": true,
            "staleLeft": {
              "near_dup_df": 0,
              "near_dup_edges": 0,
              "near_dup_lsh_buckets": 0,
              "near_dup_signatures": 0,
            },
          },
        ],
        "final": {
          "near_dup_df": {
            "m-active": 20,
          },
          "near_dup_edges": {
            "m-active": 20,
          },
          "near_dup_lsh_buckets": {
            "m-active": 20,
          },
          "near_dup_signatures": {
            "m-active": 20,
          },
        },
      }
    `);
  });
});
