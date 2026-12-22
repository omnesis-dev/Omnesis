// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { resolveWorkerEntry } from "@omnesis/core";
import { createIndexDatabase, upsertChunks } from "../indexer/db.js";
import { encodeVector, vectorCodesStep } from "../indexer/vector-codes.js";
import { ThreadedRowReaders } from "../workers/row-readers.js";
import { closeTempDb } from "./test-utils.js";
import {
  awaitRowJob,
  createRowJob,
  scoreBounds,
  UNBOUNDED,
  workOnRowJob,
} from "./vector-bounds.js";
import { hnswSearchCandidates, type VectorSearchCost } from "./vector-hnsw.js";
import type Database from "better-sqlite3";
import type { VectorReadSource } from "../indexer/usearch-index.js";
import type { SearchFilters } from "./types.js";

/** A small seeded generator, so a failure repeats. */
function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomVector(next: () => number, dim: number, near?: Float32Array, spread = 1) {
  return Float32Array.from({ length: dim }, (_, i) => (near?.[i] ?? 0) + (next() - 0.5) * spread);
}

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return dot / Math.sqrt(aa * bb);
}

const norm = (v: Float32Array) => Math.sqrt(v.reduce((sum, x) => sum + x * x, 0));

describe("score bounds", () => {
  test("always contain the exact cosine", () => {
    const next = random(1);
    for (const dim of [2, 3, 16, 384]) {
      for (let i = 0; i < 400; i++) {
        const query = randomVector(next, dim);
        const shapes = [
          randomVector(next, dim),
          randomVector(next, dim, query, 0.05),
          randomVector(next, dim).map((x) => x * 1e-6),
          // One huge component leaves the others few levels: the coarsest code there is.
          randomVector(next, dim).map((x, j) => (j === 0 ? 100 : x)),
          query,
          query.map((x) => -x),
        ];
        for (const vector of shapes) {
          const { code, residual } = encodeVector(Buffer.from(vector.buffer))!;
          const { lower, upper } = scoreBounds(query, norm(query), code, residual);
          const exact = cosine(query, vector);
          expect(lower).toBeLessThanOrEqual(exact);
          expect(upper).toBeGreaterThanOrEqual(exact);
        }
      }
    }
  });

  test("say nothing about a code they cannot read", () => {
    const query = new Float32Array([1, 0]);
    expect(scoreBounds(query, 1, Buffer.from([1, 2, 3]), 0)).toEqual(UNBOUNDED);
    expect(scoreBounds(query, 1, Buffer.from([0, 0]), 0)).toEqual(UNBOUNDED);
    expect(scoreBounds(query, 1, Buffer.from([1, 0]), 1.5)).toEqual(UNBOUNDED);
    expect(scoreBounds(new Float32Array(2), 0, Buffer.from([1, 0]), 0)).toEqual(UNBOUNDED);
  });
});

describe("a search that skips rows by their bounds", () => {
  const DIM = 64;
  const ROWS = 400;
  let db: Database.Database;
  let path: string;
  let readers: ThreadedRowReaders;
  let query: Float32Array;

  beforeEach(() => {
    path = join(tmpdir(), `omnesis-vector-bounds-${randomUUID()}.db`);
    db = createIndexDatabase(path);
    const next = random(7);
    query = randomVector(next, DIM);
    const repeated = randomVector(next, DIM, query, 1);
    upsertChunks(
      db,
      Array.from({ length: ROWS }, (_, i) => ({
        id: `c${i}`,
        documentId: `doc-${i}`,
        chunkIndex: 0,
        content: `chunk ${i}`,
        // Some chunks share a vector, so their scores tie; a few have none yet.
        embedding:
          i % 50 === 3 ? null : i % 10 === 0 ? repeated : randomVector(next, DIM, query, 2),
        sourceId: i % 3 === 0 ? "gmail" : "apple-notes",
        documentType: "note",
        title: `title ${i}`,
        sourceCreatedAt: `2026-03-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z`,
        tags: i % 40 === 0 ? ["rare"] : ["common"],
      })),
    );
    readers = start(2);
  });

  afterEach(async () => {
    await readers.close();
    closeTempDb(db);
  });

  function start(count: number, indexDbPath = path): ThreadedRowReaders {
    return new ThreadedRowReaders(
      count,
      resolveWorkerEntry(
        "../workers/row-reader-worker.ts",
        import.meta.url,
        "../workers/register-tsx.mjs",
      ),
      { indexDbPath, backgroundWorkerNice: 0 },
      () => {},
    );
  }

  function fill(): void {
    while (vectorCodesStep(db, { enabled: true, batchSize: 100 }) !== "idle");
  }

  function graph(): VectorReadSource {
    const rowids = db.prepare("SELECT rowid FROM chunks").pluck().all() as number[];
    const hits = rowids.map((r) => ({ key: BigInt(r), distance: r % 17 }));
    return {
      search: (_: Float32Array, k: number) => hits.slice(0, k),
      encoding: () => "b1",
      size: () => hits.length,
    } as unknown as VectorReadSource;
  }

  function search(filters: SearchFilters, limit: number, withReaders?: ThreadedRowReaders) {
    const cost: VectorSearchCost = { rowsRead: 0, graphMs: 0, boundsMs: 0, readMs: 0 };
    const results = hnswSearchCandidates(graph(), db, query, filters, limit, {
      alwaysOverFetch: true,
      hnswOverFetch: 100,
      readers: withReaders,
      cost,
    });
    return { results, rowsRead: cost.rowsRead };
  }

  const FILTERS: Array<[string, SearchFilters]> = [
    ["no filter", {}],
    ["a source filter", { sourceIds: ["gmail"] }],
    ["a filter few rows pass", { tags: ["rare"] }],
    ["a filter no row passes", { tags: ["absent"] }],
    ["a date range", { dateFrom: "2026-03-10", dateTo: "2026-03-12" }],
  ];

  test.each(FILTERS)("returns exactly what reading every row returns, with %s", (_, filters) => {
    fill();
    for (const limit of [1, 10, 50, 399]) {
      expect(search(filters, limit, readers).results).toEqual(search(filters, limit).results);
    }
  });

  test("reads only a part of the rows", () => {
    fill();
    expect(search({}, 10).rowsRead).toBe(ROWS);
    expect(search({}, 10, readers).rowsRead).toBeLessThan(ROWS / 3);
  });

  test("is exact while only some rows have a code, and when none has", () => {
    const expected = search({}, 10).results;
    expect(search({}, 10, readers).results).toEqual(expected);
    for (let i = 0; i < 3; i++) vectorCodesStep(db, { enabled: true, batchSize: 100 });
    expect(search({}, 10, readers).results).toEqual(expected);
  });

  test("is exact with no helper thread, and with helpers that die", async () => {
    fill();
    const expected = search({}, 10).results;
    const alone = start(0);
    expect(search({}, 10, alone).results).toEqual(expected);
    const dead = start(2, join(tmpdir(), "omnesis-no-such-dir", "index.db"));
    expect(search({}, 10, dead).results).toEqual(expected);
    await dead.close();
  });

  test("a row a helper claimed and never finished is unknown once the wait ends", () => {
    fill();
    const rowids = db.prepare("SELECT rowid FROM chunks LIMIT 5").pluck().all() as number[];
    const job = createRowJob("bounds", rowids, query);
    Atomics.add(job.progress, 0, 1);
    workOnRowJob(db, job);
    expect(awaitRowJob(job, 20)).toBe(false);
    expect([...job.bounds.slice(0, 2)]).toEqual([-Infinity, Infinity]);
    expect([...job.bounds.slice(2)].every(Number.isFinite)).toBe(true);
  });

  test("a stored vector that is not a number does not push out better rows", () => {
    db.prepare("UPDATE chunks SET embedding = ? WHERE document_id IN ('doc-1', 'doc-2')").run(
      Buffer.from(new Float32Array(DIM).fill(NaN).buffer),
    );
    fill();
    const all = search({}, 10).results;
    expect(all.every((r) => Number.isFinite(r.score))).toBe(true);
    expect(search({}, 10, readers).results).toEqual(all);
  });
});
