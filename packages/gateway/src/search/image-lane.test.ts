// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createIndexDatabase, EMBEDDING_DIM, upsertChunks } from "../indexer/db.js";
import { imageLaneCandidates } from "./image-lane.js";
import { closeTempDb } from "./test-utils.js";
import type Database from "better-sqlite3";

let db: Database.Database;
let path: string;

function insert(id: string, sourceId: string, createdAt = "2026-06-01T10:00:00.000Z"): void {
  upsertChunks(db, [
    {
      id: `${id}-0`,
      documentId: id,
      chunkIndex: 0,
      content: `Invented photo ${id}`,
      embedding: new Float32Array(EMBEDDING_DIM),
      sourceId,
      documentType: "photo",
      title: id,
      sourceCreatedAt: createdAt,
    },
  ]);
}

beforeEach(() => {
  path = join(tmpdir(), `omnesis-image-lane-${randomUUID()}.db`);
  db = createIndexDatabase(path);
});
afterEach(() => closeTempDb(db));

const match = (documentId: string, strength: number, etag = documentId) => ({
  documentId,
  strength,
  etag,
});

describe("imageLaneCandidates", () => {
  it("keeps the image order rather than the newest first", () => {
    insert("old", "camera:one", "2024-01-01T00:00:00.000Z");
    insert("new", "camera:one", "2026-01-01T00:00:00.000Z");
    const found = imageLaneCandidates(
      db,
      [match("old", 0.9), match("new", 0.8)],
      {},
      undefined,
      10,
    );
    expect(found.map((c) => [c.documentId, c.rank])).toEqual([
      ["old", 1],
      ["new", 2],
    ]);
  });

  it("gives no rank to a match the search's filters or documents exclude", () => {
    insert("a", "camera:one");
    insert("b", "camera:two");
    insert("c", "camera:two");
    const matches = [match("a", 0.9), match("gone", 0.85), match("b", 0.8), match("c", 0.7)];
    expect(
      imageLaneCandidates(db, matches, { sourceIds: ["camera:two"] }, undefined, 10).map((c) => [
        c.documentId,
        c.rank,
      ]),
    ).toEqual([
      ["b", 1],
      ["c", 2],
    ]);
    expect(imageLaneCandidates(db, matches, {}, ["c"], 10).map((c) => c.documentId)).toEqual(["c"]);
    expect(imageLaneCandidates(db, matches, {}, [], 10)).toEqual([]);
  });

  it("keeps one of several identical pictures, among those the search may return", () => {
    insert("a", "camera:one");
    insert("a-again", "camera:two");
    const matches = [match("a", 0.9, "same"), match("a-again", 0.9, "same")];
    const ids = (filters: Parameters<typeof imageLaneCandidates>[2]) =>
      imageLaneCandidates(db, matches, filters, undefined, 10).map((c) => c.documentId);
    expect(ids({})).toEqual(["a"]);
    expect(ids({ sourceIds: ["camera:two"] })).toEqual(["a-again"]);
  });

  it("reads past the first batch when the filter leaves few of the best matches", () => {
    for (let i = 0; i < 250; i++) insert(`x${i}`, "camera:one");
    insert("wanted", "camera:two");
    const matches = [
      ...Array.from({ length: 250 }, (_, i) => match(`x${i}`, 0.9)),
      match("wanted", 0.5),
    ];
    const found = imageLaneCandidates(db, matches, { sourceIds: ["camera:two"] }, undefined, 5);
    expect(found.map((c) => c.documentId)).toEqual(["wanted"]);
    expect(imageLaneCandidates(db, matches, {}, undefined, 5)).toHaveLength(5);
  });
});
