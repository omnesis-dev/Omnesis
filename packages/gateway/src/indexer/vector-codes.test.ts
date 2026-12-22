// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeTempDb } from "../search/test-utils.js";
import {
  createIndexDatabase,
  deleteChunksByDocument,
  flipActiveIndexVersion,
  openIndexDb,
  upsertChunks,
  wipeAndRecreateVectorIndex,
  type ChunkUpsertInput,
} from "./db.js";
import { encodeVector, vectorCodesStep, walBacklogPages } from "./vector-codes.js";
import type Database from "better-sqlite3";

const DIM = 16;
let db: Database.Database;

beforeEach(() => {
  db = createIndexDatabase(join(tmpdir(), `omnesis-vector-codes-${randomUUID()}.db`));
});
afterEach(() => closeTempDb(db));

function vector(seed: number): Float32Array {
  return Float32Array.from({ length: DIM }, (_, i) => Math.sin(seed * 7.3 + i * 1.7));
}

function chunk(doc: string, embedding: Float32Array | null): ChunkUpsertInput {
  return {
    id: `${doc}-0`,
    documentId: doc,
    chunkIndex: 0,
    content: doc,
    embedding,
    sourceId: "gmail",
    documentType: "email",
    title: doc,
    sourceCreatedAt: "2026-03-10T00:00:00Z",
  };
}

function rowid(doc: string): number {
  return db.prepare("SELECT rowid FROM chunks WHERE document_id = ?").pluck().get(doc) as number;
}

function run(enabled = true, batchSize = 2): string[] {
  const steps: string[] = [];
  for (let i = 0; i < 100; i++) {
    const step = vectorCodesStep(db, { enabled, batchSize });
    if (step === "idle") return steps;
    steps.push(step);
  }
  throw new Error("the codes never settled");
}

/** Every stored vector has exactly its own code, and nothing else has one. */
function expectCodesMatchVectors(): void {
  const codes = db
    .prepare("SELECT chunk_rowid, residual, code FROM vector_codes ORDER BY chunk_rowid")
    .all();
  const expected = (
    db
      .prepare("SELECT rowid, embedding FROM chunks WHERE embedding IS NOT NULL ORDER BY rowid")
      .all() as Array<{ rowid: number; embedding: Buffer }>
  ).map((row) => ({ chunk_rowid: row.rowid, ...encodeVector(row.embedding)! }));
  expect(codes).toEqual(
    expected.map(({ chunk_rowid, residual, code }) => ({ chunk_rowid, residual, code })),
  );
}

const codeCount = () => db.prepare("SELECT count(*) FROM vector_codes").pluck().get() as number;
const tables = () =>
  db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'vector_codes%'").pluck().all();

describe("compact vector codes", () => {
  test("nothing is created while the feature is off", () => {
    upsertChunks(db, [chunk("a", vector(1))]);
    expect(run(false)).toEqual([]);
    expect(tables()).toEqual([]);
  });

  test("covers the vectors already stored, a batch at a time", () => {
    upsertChunks(db, [
      ...[1, 2, 3, 4, 5].map((n) => chunk(`doc-${n}`, vector(n))),
      chunk("no-vector", null),
      chunk("zero", new Float32Array(DIM)),
    ]);
    const steps = run();
    expect(steps[0]).toBe("created");
    expect(steps.at(-1)).toBe("fill-complete");
    expect(codeCount()).toBe(5);
  });

  test("a changed vector loses its code at once and gets a new one", () => {
    upsertChunks(db, [chunk("a", vector(1)), chunk("b", vector(2))]);
    run();
    db.prepare("UPDATE chunks SET embedding = ? WHERE document_id = 'a'").run(
      Buffer.from(vector(9).buffer),
    );
    expect(db.prepare("SELECT chunk_rowid FROM vector_codes").pluck().all()).toEqual([rowid("b")]);
    run();
    expectCodesMatchVectors();
  });

  test("a chunk that takes over a deleted chunk's rowid never has its code", () => {
    upsertChunks(db, [chunk("a", vector(1)), chunk("b", vector(2))]);
    run();
    const reused = rowid("b");
    deleteChunksByDocument(db, "b");
    expect(codeCount()).toBe(1);
    upsertChunks(db, [chunk("c", vector(3))]);
    expect(rowid("c")).toBe(reused);
    expect(codeCount()).toBe(1);
    run();
    expectCodesMatchVectors();
  });

  test("REPLACE, which fires no delete trigger, leaves no stale code", () => {
    upsertChunks(db, [chunk("a", vector(1))]);
    run();
    db.prepare(
      `INSERT OR REPLACE INTO chunks
         (rowid, id, document_id, chunk_index, content, source_id, title, source_created_at, embedding)
       VALUES (?, 'a-0', 'a', 0, 'a', 'gmail', 'a', '2026-03-10T00:00:00Z', ?)`,
    ).run(rowid("a"), Buffer.from(vector(5).buffer));
    expect(codeCount()).toBe(0);
    run();
    expectCodesMatchVectors();
  });

  test("chunks written while the first fill runs are covered", () => {
    upsertChunks(
      db,
      [1, 2, 3, 4].map((n) => chunk(`doc-${n}`, vector(n))),
    );
    vectorCodesStep(db, { enabled: true, batchSize: 2 });
    vectorCodesStep(db, { enabled: true, batchSize: 2 });
    upsertChunks(db, [chunk("doc-1", vector(11)), chunk("late", vector(12))]);
    deleteChunksByDocument(db, "doc-4");
    run();
    expectCodesMatchVectors();
    expect(codeCount()).toBe(4);
  });

  test("switching to another embedding model leaves no code of the old one", () => {
    upsertChunks(db, [chunk("a", vector(1)), chunk("b", vector(2)), chunk("c", vector(3))]);
    run();
    const stage = db.prepare(
      "INSERT INTO chunk_embeddings_building (chunk_rowid, embedding) VALUES (?, ?)",
    );
    stage.run(rowid("a"), Buffer.from(vector(8).buffer));
    stage.run(rowid("b"), Buffer.from(vector(9).buffer));
    flipActiveIndexVersion(db, {
      newVersion: 2,
      oldVersion: 1,
      embedModel: "another-model",
      embedDim: DIM,
    });
    expect(codeCount()).toBe(0);
    run();
    expectCodesMatchVectors();
    expect(codeCount()).toBe(2);
  });

  test("wiping the vectors wipes their codes", () => {
    upsertChunks(db, [chunk("a", vector(1)), chunk("b", vector(2))]);
    run();
    wipeAndRecreateVectorIndex(db, DIM, "another-model");
    expect(codeCount()).toBe(0);
    run();
    expect(codeCount()).toBe(0);
    upsertChunks(db, [chunk("a", vector(4))]);
    run();
    expectCodesMatchVectors();
  });

  test.each([true, false])(
    "chunks can be written again when a copy of the index kept only the triggers (enabled: %s)",
    (enabled) => {
      upsertChunks(db, [chunk("a", vector(1))]);
      run();
      db.exec("DROP TABLE vector_codes; DROP TABLE vector_codes_pending");
      run(enabled);
      upsertChunks(db, [chunk("a", vector(2)), chunk("b", vector(3))]);
      run(enabled);
      if (enabled) expectCodesMatchVectors();
      else expect(tables()).toEqual([]);
    },
  );

  test("a read that holds the write-ahead log shows as backlog until it ends", () => {
    upsertChunks(
      db,
      Array.from({ length: 1_500 }, (_, n) => chunk(`doc-${n}`, vector(n))),
    );
    db.pragma("wal_checkpoint(PASSIVE)");
    expect(walBacklogPages(db)).toBe(0);
    const reader = openIndexDb(db.name, { readonly: true });
    reader.exec("BEGIN");
    reader.prepare("SELECT count(*) FROM chunks").get();
    run(true, 500);
    expect(walBacklogPages(db)).toBeGreaterThan(0);
    reader.exec("COMMIT");
    reader.close();
    db.pragma("wal_checkpoint(PASSIVE)");
    expect(walBacklogPages(db)).toBe(0);
  });

  test("turned off, the codes stop being readable at once and are then removed", () => {
    upsertChunks(
      db,
      [1, 2, 3].map((n) => chunk(`doc-${n}`, vector(n))),
    );
    run();
    expect(vectorCodesStep(db, { enabled: false, batchSize: 2 })).toBe("retired");
    expect(() => codeCount()).toThrow(/no such table/);
    // Nothing maintains the codes now; turned on again, they are rebuilt, not reused.
    upsertChunks(db, [chunk("doc-1", vector(20))]);
    run();
    expectCodesMatchVectors();
    run(false);
    expect(tables()).toEqual([]);
  });
});
