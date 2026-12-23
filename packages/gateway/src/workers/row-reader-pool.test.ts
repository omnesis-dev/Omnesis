// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { resolveWorkerEntry } from "@omnesis/core";
import { createIndexDatabase, openIndexDb, upsertChunks } from "../indexer/db.js";
import { hnswSearchCandidates, type VectorSearchCost } from "../search/vector-hnsw.js";
import { bm25Search } from "../search/bm25.js";
import { awaitRowJob, createRowJob, workOnRowJob } from "../search/row-job.js";
import { READER_BYTES, readersFor, RowReaderPool } from "./row-reader-pool.js";
import { SharedRowReaders } from "./row-readers.js";
import type Database from "better-sqlite3";
import type { VectorReadSource } from "../indexer/usearch-index.js";
import type { SearchFilters } from "../search/types.js";

const MIB = 1024 * 1024;
const PLENTY = 64 * 1024 * MIB;
const DIM = 64;
const ROWS = 400;

let dir: string;
let path: string;
let db: Database.Database;
let pools: RowReaderPool[];
let links: SharedRowReaders[];
let query: Float32Array;

/** A repeatable stream of numbers in [0, 1). */
function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function seed(target: Database.Database): void {
  const next = random(7);
  const vector = () => new Float32Array(DIM).map(() => next() - 0.5);
  const near = () => query.map((x) => x + (next() - 0.5) * 2);
  query = vector();
  const repeated = near();
  upsertChunks(
    target,
    Array.from({ length: ROWS }, (_, i) => ({
      id: `c${i}`,
      documentId: `doc-${i}`,
      chunkIndex: 0,
      content: `harbour note ${i}`,
      // Some chunks share a vector, so their scores tie; a few have none yet.
      embedding: i % 50 === 3 ? null : i % 10 === 0 ? repeated : near(),
      sourceId: i % 3 === 0 ? "gmail" : "apple-notes",
      documentType: "note",
      title: `title ${i}`,
      sourceCreatedAt: `2026-03-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z`,
      tags: i % 40 === 0 ? ["rare"] : ["common"],
    })),
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-row-readers-"));
  path = join(dir, "index.db");
  db = createIndexDatabase(path);
  seed(db);
  pools = [];
  links = [];
});

afterEach(async () => {
  for (const link of links) link.close();
  await Promise.all(pools.map((pool) => pool.close()));
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function pool(options: Partial<ConstructorParameters<typeof RowReaderPool>[0]> = {}) {
  const created = new RowReaderPool({
    entry: resolveWorkerEntry(
      "./row-reader-worker.ts",
      import.meta.url,
      "./register-strip-types.mjs",
    ),
    indexDbPath: path,
    backgroundWorkerNice: 0,
    maxThreads: 3,
    headroom: () => PLENTY,
    reserveBytes: 512 * MIB,
    cores: 16,
    ...options,
  });
  pools.push(created);
  const readers = new SharedRowReaders(created.link);
  links.push(readers);
  return { pool: created, readers };
}

const up = (readers: SharedRowReaders, count: number) =>
  vi.waitFor(() => expect(readers.helpers).toBe(count), { timeout: 10_000, interval: 5 });

function graph(): VectorReadSource {
  const rowids = db.prepare("SELECT rowid FROM chunks").pluck().all() as number[];
  const hits = rowids.map((r) => ({ key: BigInt(r), distance: r % 17 }));
  return {
    search: (_: Float32Array, k: number) => hits.slice(0, k),
    encoding: () => "b1",
    size: () => hits.length,
  } as unknown as VectorReadSource;
}

function search(filters: SearchFilters, limit: number, readers?: SharedRowReaders) {
  const cost: VectorSearchCost = { graphMs: 0, rowsMs: 0, rowReaders: 0 };
  const results = hnswSearchCandidates(graph(), db, query, filters, limit, {
    alwaysOverFetch: true,
    hnswOverFetch: 100,
    readers,
    cost,
  });
  return { results, cost };
}

describe("a search with row readers", () => {
  test.each<[string, SearchFilters]>([
    ["no filter", {}],
    ["a source filter", { sourceIds: ["gmail"] }],
    ["a filter few rows pass", { tags: ["rare"] }],
    ["a filter no row passes", { tags: ["absent"] }],
    ["a date range", { dateFrom: "2026-03-10", dateTo: "2026-03-12" }],
  ])("returns exactly what one thread returns, with %s", async (_, filters) => {
    const { pool: p, readers } = pool();
    p.touch();
    await up(readers, 3);
    for (const limit of [1, 10, 50, 399]) {
      expect(search(filters, limit, readers).results).toEqual(search(filters, limit).results);
    }
    expect(search(filters, 10, readers).cost.rowReaders).toBe(3);
  });

  test("keyword matches are the same", async () => {
    const { pool: p, readers } = pool();
    p.touch();
    await up(readers, 3);
    expect(bm25Search(db, "harbour note", {}, 20, { readers })).toEqual(
      bm25Search(db, "harbour note", {}, 20),
    );
  });

  test("a stored vector that is not a number does not push out better rows", async () => {
    db.prepare("UPDATE chunks SET embedding = ? WHERE document_id IN ('doc-1', 'doc-2')").run(
      Buffer.from(new Float32Array(DIM).fill(NaN).buffer),
    );
    const { pool: p, readers } = pool();
    p.touch();
    await up(readers, 3);
    const alone = search({}, 10).results;
    expect(alone.every((r) => Number.isFinite(r.score))).toBe(true);
    expect(search({}, 10, readers).results).toEqual(alone);
  });

  test("stays the same while readers come and go", async () => {
    let headroom = PLENTY;
    const { pool: p, readers } = pool({ headroom: () => headroom });
    const alone = search({}, 10).results;
    expect(search({}, 10, readers).results).toEqual(alone);
    p.touch();
    for (let i = 0; i < 30; i++) {
      headroom = i % 2 ? PLENTY : 0;
      p.adjust();
      expect(search({}, 10, readers).results).toEqual(alone);
      await new Promise((resolve) => setImmediate(resolve));
    }
  });

  test("a row another thread claimed and never finished is unknown once the wait ends", () => {
    const rowids = db.prepare("SELECT rowid FROM chunks LIMIT 3").pluck().all() as number[];
    const job = createRowJob("score", rowids, query);
    Atomics.add(job.progress, 0, 1);
    workOnRowJob(db, job);
    expect(awaitRowJob(job, 20)).toBe(false);
    expect([...job.scores].map(Number.isFinite)).toEqual([false, true, true]);
  });

  test("readers of an encrypted index take its key", async () => {
    const key = randomBytes(32);
    const sealed = join(dir, "sealed.db");
    const writer = createIndexDatabase(sealed, { encryptionKey: key });
    seed(writer);
    writer.close();
    const { pool: p, readers } = pool({
      indexDbPath: sealed,
      indexDbKeyHex: key.toString("hex"),
    });
    p.touch();
    await up(readers, 3);
    const handle = openIndexDb(sealed, { readonly: true, encryptionKey: key });
    try {
      const rowids = handle.prepare("SELECT rowid FROM chunks").pluck().all() as number[];
      const job = createRowJob("score", rowids, query);
      workOnRowJob(handle, job);
      expect(readers.score(handle, query, rowids)).toEqual(job.scores);
    } finally {
      handle.close();
    }
  });
});

describe("how many readers run", () => {
  test("follows the headroom beyond the reserve", () => {
    const reserve = 1024 * MIB;
    expect(readersFor(0, reserve, 8)).toBe(0);
    expect(readersFor(reserve + 127 * MIB, reserve, 8)).toBe(0);
    expect(readersFor(reserve + 512 * MIB, reserve, 8)).toBe(4);
    expect(readersFor(PLENTY, reserve, 8)).toBe(8);
  });

  test("is none until a search, then up to the setting and the cores", async () => {
    const { pool: p, readers } = pool({ maxThreads: 8, cores: 2 });
    p.adjust();
    expect(p.size).toBe(0);
    p.touch();
    expect(p.size).toBe(2);
    await up(readers, 2);
  });

  test("drops at once when memory is short, and grows back only with room to spare", async () => {
    let headroom = PLENTY;
    const { pool: p, readers } = pool({ headroom: () => headroom });
    p.touch();
    await up(readers, 3);

    // Room for two, counting what the three hold themselves.
    headroom = (512 + 2 * 128 + 10) * MIB - 3 * READER_BYTES;
    p.adjust();
    expect(readers.helpers).toBe(2);

    // Room for three, but not beyond the margin that keeps the count steady.
    headroom = (512 + 3 * 128 + 10) * MIB - 2 * READER_BYTES;
    p.adjust();
    expect(p.size).toBe(2);

    headroom = 0;
    p.adjust();
    expect(readers.helpers).toBe(0);
    headroom = PLENTY;
    p.adjust();
    await up(readers, 3);
  });

  test("goes to zero after a quiet spell and back up with the next search", async () => {
    const { pool: p, readers } = pool({ idleMs: 60_000 });
    p.touch();
    await up(readers, 3);
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 59_000);
    p.adjust();
    expect(readers.helpers).toBe(3);
    now.mockReturnValue(Date.now() + 2_000);
    p.adjust();
    now.mockRestore();
    expect(readers.helpers).toBe(0);
    p.touch();
    await up(readers, 3);
  });

  test("a reader that dies is replaced", async () => {
    const { pool: p, readers } = pool();
    p.touch();
    await up(readers, 3);
    const [first] = (p as unknown as { readers: Set<{ worker: { terminate(): void } }> }).readers;
    first.worker.terminate();
    await up(readers, 2);
    p.adjust();
    await up(readers, 3);
  });

  test("readers that never come up are given up on, and searches go on", async () => {
    const { pool: p, readers } = pool({
      indexDbPath: join(dir, "missing.db"),
      maxFailures: 3,
    });
    p.touch();
    await vi.waitFor(() => expect(p.size).toBe(0), { timeout: 10_000 });
    p.touch();
    p.adjust();
    expect(p.size).toBe(0);
    expect(search({}, 10, readers).results).toEqual(search({}, 10).results);
  });

  test("closing stops every thread and starts no more", async () => {
    const { pool: p, readers } = pool();
    p.touch();
    await up(readers, 3);
    await p.close();
    p.touch();
    expect(p.size).toBe(0);
    expect(readers.helpers).toBe(0);
  });
});
