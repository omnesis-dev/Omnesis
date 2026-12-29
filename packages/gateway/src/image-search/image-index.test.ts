// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DocumentPreviewStore } from "../previews/store.js";
import { openEncryptedSqlite, type EncryptedSqliteDatabase } from "../sqlite-encryption.js";
import { ImageIndex, MAX_ATTEMPTS } from "./image-index.js";

const MODEL = "local/pictures";
/** Searches near none of the pictures, whose average is the origin. */
const REFERENCE = [
  [0.1, 0],
  [-0.1, 0],
  [0, 0.1],
  [0, -0.1],
].map((v) => Float32Array.from(v));
let path: string;
let store: DocumentPreviewStore;
let db: EncryptedSqliteDatabase;
let index: ImageIndex;

/** Keep an invented picture; `shade` stands for its pixels. */
function keep(documentId: string, shade: number, capturedAt = "2026-05-01T10:00:00.000Z") {
  return store.put({
    documentId,
    sourceId: "camera:one",
    contentType: "image/jpeg",
    width: 4,
    height: 4,
    capturedAt,
    bytes: new Uint8Array([0xff, 0xd8, 0xff, shade]),
  });
}

const vectorRows = () =>
  db
    .prepare<[], { document_id: string }>("SELECT document_id FROM image_vectors ORDER BY 1")
    .all()
    .map((row) => row.document_id);

beforeEach(() => {
  path = join(tmpdir(), `omnesis-image-index-${randomUUID()}.db`);
  store = DocumentPreviewStore.open(path, null);
  db = openEncryptedSqlite(path);
  index = new ImageIndex(db);
});
afterEach(() => {
  db.close();
  store.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
});

describe("ImageIndex", () => {
  it("lists pictures without a vector newest first, and none twice", () => {
    keep("older", 1, "2025-01-01T00:00:00.000Z");
    const newer = keep("newer", 2, "2026-01-01T00:00:00.000Z");
    expect(index.pending(MODEL, 10).map((p) => p.documentId)).toEqual(["newer", "older"]);
    index.store(MODEL, "newer", newer.etag, Float32Array.of(1, 0));
    expect(index.pending(MODEL, 10).map((p) => p.documentId)).toEqual(["older"]);
    expect(index.counts(MODEL)).toEqual({ embedded: 1, failed: 0 });
  });

  it("puts a picture stored mid-backlog ahead of the backlog", () => {
    for (let i = 0; i < 4; i++) keep(`backlog${i}`, i);
    index.pending(MODEL, 1);
    const fresh = keep("fresh", 9, "2020-01-01T00:00:00.000Z");
    index.pictureStored("fresh", fresh.etag);
    expect(index.pending(MODEL, 1)[0]!.documentId).toBe("fresh");
  });

  it("lists a picture that arrives once the backlog is done a single time", () => {
    const first = keep("first", 1);
    index.pending(MODEL, 8);
    index.store(MODEL, "first", first.etag, Float32Array.of(1, 0));
    expect(index.pending(MODEL, 8)).toEqual([]);
    index.pictureStored("a", keep("a", 2).etag);
    index.pictureStored("b", keep("b", 3).etag);
    expect(index.pending(MODEL, 8).map((p) => p.documentId)).toEqual(["b", "a"]);
  });

  it("gives a copy of an embedded picture the same vector without asking the model", () => {
    const first = keep("first", 7);
    index.store(MODEL, "first", first.etag, Float32Array.of(1, 0));
    keep("copy", 7);
    expect(index.pending(MODEL, 10)).toEqual([]);
    expect(vectorRows()).toEqual(["copy", "first"]);
  });

  it("drops a vector with its picture, whichever connection deletes it", async () => {
    const a = keep("a", 1);
    const b = keep("b", 2);
    index.store(MODEL, "a", a.etag, Float32Array.of(1, 0));
    index.store(MODEL, "b", b.etag, Float32Array.of(0, 1));
    await store.deleteForDocuments(["a"]);
    index.picturesDeleted(["a"]);
    expect(vectorRows()).toEqual(["b"]);
    const { matches, compared } = index.search(MODEL, Float32Array.of(0, 1), REFERENCE, 100);
    expect(compared).toBe(1);
    expect(matches.map((m) => m.documentId)).toEqual(["b"]);
  });

  it("embeds a replaced picture again and refuses the old picture's late vector", () => {
    const old = keep("a", 1);
    index.store(MODEL, "a", old.etag, Float32Array.of(1, 0));
    const replaced = keep("a", 2);
    index.pictureStored("a", replaced.etag);
    expect(vectorRows()).toEqual([]);
    expect(index.store(MODEL, "a", old.etag, Float32Array.of(1, 0))).toBe(false);
    expect(index.pending(MODEL, 10).map((p) => p.etag)).toEqual([replaced.etag]);
  });

  it("stops asking about a picture the model cannot read, and asks again for another model", () => {
    keep("a", 1);
    index.recordFailure(MODEL, "a", true);
    expect(index.pending(MODEL, 10)).toEqual([]);
    expect(index.counts(MODEL)).toEqual({ embedded: 0, failed: 1 });
    expect(index.pending("other/model", 10)).toHaveLength(1);

    keep("b", 2);
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      index.recordFailure(MODEL, "b", false);
      expect(index.pending(MODEL, 10)).toHaveLength(1);
    }
    index.recordFailure(MODEL, "b", false);
    expect(index.pending(MODEL, 10)).toEqual([]);
  });

  it("answers the same after a restart, from the stored vectors", () => {
    const a = keep("a", 1);
    const b = keep("b", 2);
    index.store(MODEL, "a", a.etag, Float32Array.of(0.9, 0.1));
    index.store(MODEL, "b", b.etag, Float32Array.of(0.1, 0.9));
    const query = Float32Array.of(1, 0);
    const before = index.search(MODEL, query, REFERENCE, 100);
    expect(before.matches[0]!.documentId).toBe("a");
    expect(new ImageIndex(db).search(MODEL, query, REFERENCE, 100)).toEqual(before);
  });

  it("gives identical pictures one etag, for the search to keep one it may return", () => {
    const a = keep("a", 5);
    index.store(MODEL, "a", a.etag, Float32Array.of(1, 0));
    keep("a-again", 5);
    index.pending(MODEL, 1);
    const { matches } = index.search(MODEL, Float32Array.of(1, 0), REFERENCE, 100);
    expect(matches.map((match) => [match.documentId, match.etag])).toEqual([
      ["a", a.etag],
      ["a-again", a.etag],
    ]);
  });

  it("returns nothing when the nearest picture is no closer than to an ordinary search", () => {
    const a = keep("a", 1);
    index.store(MODEL, "a", a.etag, Float32Array.of(1, 0));
    expect(index.search(MODEL, Float32Array.of(0.1, 0.99), REFERENCE, 100)).toEqual({
      matches: [],
      compared: 1,
    });
  });

  it("refuses to mix vector lengths under one model", () => {
    const a = keep("a", 1);
    const b = keep("b", 2);
    index.store(MODEL, "a", a.etag, Float32Array.of(1, 0));
    expect(() => index.store(MODEL, "b", b.etag, Float32Array.of(1, 0, 0))).toThrow(/dimensions/);
    expect(() => index.search(MODEL, Float32Array.of(1, 0, 0), REFERENCE, 100)).toThrow(
      /dimensions/,
    );
  });

  it("forgets one model's vectors, or every other model's", () => {
    const a = keep("a", 1);
    index.store(MODEL, "a", a.etag, Float32Array.of(1, 0));
    index.store("new/model", "a", a.etag, Float32Array.of(1, 0, 0));
    while (index.forgetOthers("new/model"));
    expect(index.counts(MODEL).embedded).toBe(0);
    expect(index.counts("new/model").embedded).toBe(1);
    while (index.forget("new/model"));
    expect(vectorRows()).toEqual([]);
    expect(index.pending("new/model", 5)).toHaveLength(1);
  });
});
