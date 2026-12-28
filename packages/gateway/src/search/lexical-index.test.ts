// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
type Db = Database.Database;
import {
  createIndexDatabase,
  EMBEDDING_DIM,
  enqueueDocumentIndexPurge,
  openIndexDb,
  repointChunkSource,
  upsertChunks,
  type ChunkUpsertInput,
} from "../indexer/db.js";
import { bm25Search, type LexicalRanker } from "./bm25.js";
import { lexicalVersion } from "./lexical-versions.js";

const VERSION_0 = lexicalVersion(0)!;
import { LexicalIndex, type LexicalIndexAlert } from "./lexical-index.js";
import { closeTempDb } from "./test-utils.js";
import type Database from "better-sqlite3";

let db: Db;
let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "omnesis-lexical-index-"));
  db = createIndexDatabase(join(directory, "index.db"));
});

afterEach(() => {
  vi.restoreAllMocks();
  closeTempDb(db);
  rmSync(directory, { recursive: true, force: true });
});

function chunk(
  overrides: Partial<ChunkUpsertInput> & { id: string; documentId: string },
): ChunkUpsertInput {
  return {
    chunkIndex: 0,
    content: "",
    embedding: new Float32Array(EMBEDDING_DIM).fill(0),
    sourceId: "gmail",
    documentType: "email",
    title: "",
    sourceCreatedAt: "2026-03-10T00:00:00Z",
    ...overrides,
  };
}

const WORDS = [
  "budget",
  "review",
  "quarterly",
  "the",
  "a",
  "marathon",
  "training",
  "invoice",
  "studio",
  "northstar",
  "running",
  "runs",
  "café",
  "résumé",
  "meeting",
  "notes",
];

/** A deterministic corpus with skewed word frequencies, titles and accents. */
function seedCorpus(count: number): void {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
  const pick = () => WORDS[Math.floor(rnd() ** 2 * WORDS.length)];
  const rows: ChunkUpsertInput[] = [];
  for (let i = 0; i < count; i++) {
    const body = Array.from({ length: 5 + Math.floor(rnd() * 40) }, pick).join(" ");
    const title = Array.from({ length: 1 + Math.floor(rnd() * 3) }, pick).join(" ");
    rows.push(
      chunk({
        id: `c${i}`,
        documentId: `d${i}`,
        content: body,
        title,
        sourceId: i % 5 === 0 ? "notes" : "gmail",
      }),
    );
  }
  upsertChunks(db, rows);
}

function ftsTop(match: string, k: number): { rowid: number; score: number }[] {
  return db
    .prepare<[string, number], { rowid: number; s: number }>(
      `SELECT rowid, bm25(chunks_fts, 1.0, 2.0) AS s FROM chunks_fts
       WHERE chunks_fts MATCH ? ORDER BY s, rowid LIMIT ?`,
    )
    .all(match, k)
    .map((r) => ({ rowid: r.rowid, score: -r.s }));
}

describe("LexicalIndex", () => {
  test("reproduces FTS5 bm25(chunks_fts, 1.0, 2.0) scores and order", () => {
    seedCorpus(400);
    const index = LexicalIndex.build(db);
    for (const query of [
      "budget",
      "the budget review",
      "marathon training notes",
      "runs running",
      "cafe resume",
    ]) {
      const match = query
        .split(" ")
        .map((w) => `"${w}"`)
        .join(" OR ");
      const expected = ftsTop(match, 50);
      const actual = index.rank(db, query, 50)!;
      expect(actual.map((r) => r.rowid)).toEqual(expected.map((r) => r.rowid));
      actual.forEach((r, i) => expect(r.score).toBeCloseTo(expected[i].score, 6));
    }
  });

  test("reads the length of chunks longer than one varint byte", () => {
    // Token counts of 128 and above take multi-byte varints in chunks_fts_docsize.
    upsertChunks(db, [
      chunk({ id: "c1", documentId: "d1", content: `budget ${"word ".repeat(150)}` }),
      chunk({ id: "c2", documentId: "d2", content: `budget ${"word ".repeat(20000)}` }),
      chunk({ id: "c3", documentId: "d3", content: "budget review" }),
    ]);
    const index = LexicalIndex.build(db);
    const expected = ftsTop('"budget"', 10);
    const actual = index.rank(db, "budget", 10)!;
    expect(actual.map((r) => r.rowid)).toEqual(expected.map((r) => r.rowid));
    actual.forEach((r, i) => expect(r.score).toBe(expected[i].score));
  });

  test("stems query words with the index tokenizer", () => {
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "she runs every morning" })]);
    const index = LexicalIndex.build(db);
    expect(index.rank(db, "running", 10)!.length).toBe(1);
  });

  test("expands a type-ahead prefix over unstemmed terms", () => {
    upsertChunks(db, [
      chunk({ id: "c1", documentId: "d1", content: "dinner reservation confirmed" }),
      chunk({ id: "c2", documentId: "d2", content: "re: hello" }),
      ...[
        "re: budget review",
        "re: marathon training",
        "re: studio invoice",
        "quarterly notes",
      ].map((content, i) => chunk({ id: `f${i}`, documentId: `f${i}`, content })),
    ]);
    const index = LexicalIndex.build(db);
    // `res` completes to "reservation"; its stem `re` only adds the reply at the IDF floor.
    expect(index.rank(db, "dinner res", 10, { prefixLastToken: true })![0].rowid).toBe(1);
    const res = index.rank(db, "res", 10, { prefixLastToken: true })!;
    expect(res[0].rowid).toBe(1);
    expect(res.slice(1).every((r) => r.score < res[0].score / 1000)).toBe(true);
  });

  test("a finished word in type-ahead also matches its stem", () => {
    upsertChunks(db, [
      chunk({ id: "c1", documentId: "d1", content: "notes from the quarterly meeting" }),
      chunk({ id: "c2", documentId: "d2", content: "budget review" }),
      chunk({ id: "c3", documentId: "d3", content: "marathon training" }),
    ]);
    const index = LexicalIndex.build(db);
    // "meetings" is indexed as `meet`; no term starts with "meetings".
    expect(index.rank(db, "meetings", 10, { prefixLastToken: true })!.map((r) => r.rowid)).toEqual([
      1,
    ]);
  });

  test("ranks chunks written after the build through its delta", () => {
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "budget review" })]);
    const index = LexicalIndex.build(db);
    upsertChunks(db, [chunk({ id: "c2", documentId: "d2", content: "budget budget budget" })]);
    expect(
      index
        .rank(db, "budget", 10)!
        .map((r) => r.rowid)
        .sort(),
    ).toEqual([1, 2]);
  });

  test("a first import ranks like a rebuild, including phrase weights and filtered prefixes", () => {
    const startup = LexicalIndex.build(db, { shared: true });
    // Equal document frequencies. A fictitious mean length of one puts
    // the single-word fragment ahead of the passage matching both words.
    const rows = ["opal", "opal prism cobalt yellow silver", "prism with a bronze stand"];
    for (let i = 0; i < 5; i++) rows.push("reference ".repeat(20));
    upsertChunks(
      db,
      rows.map((content, i) =>
        chunk({
          id: "p" + i,
          documentId: "p" + i,
          content,
          sourceId: i < 3 ? "box" : "shelf",
        }),
      ),
    );
    const rebuilt = LexicalIndex.build(db);
    const actual = startup.rank(db, "opal prism", 8);
    expect(actual).toEqual(rebuilt.rank(db, "opal prism", 8));
    expect(actual?.map((r) => r.rowid)).toEqual(ftsTop('"opal" OR "prism"', 8).map((r) => r.rowid));
    expect(actual?.[0].rowid).toBe(2);
    const options = { prefixLastToken: true, filter: { sourceIds: ["box"] } };
    expect(startup.rank(db, "opal pri", 8, options)).toEqual(
      rebuilt.rank(db, "opal pri", 8, options),
    );
  });

  test.each([false, true])(
    "cold length totals follow edits, compaction, deletion and rowid reuse (tokenless base %s)",
    (tokenless) => {
      if (tokenless)
        upsertChunks(db, [chunk({ id: "blank", documentId: "blank", content: "..." })]);
      const data = LexicalIndex.build(db, { shared: true }).data;
      const first = new LexicalIndex(data, { changesBatch: 1, deltaCompactMinRetired: 0 });
      const second = new LexicalIndex(data);
      const put = (id: string, content: string, title = "") =>
        upsertChunks(db, [chunk({ id, documentId: id, content, title })]);
      const check = (ranker: LexicalIndex) => {
        expect(ranker.follow(db, Infinity)).toBe(false);
        const fresh = LexicalIndex.build(db);
        expect(ranker.stats(db)?.chunkCount()).toBe(fresh.data.docCount);
        for (const query of ["mosaic", "mosaic brass", "brass brass"]) {
          const ranked = ranker.rank(db, query, 10);
          expect(ranked).toEqual(fresh.rank(db, query, 10));
          expect(ranked?.every((r) => Number.isFinite(r.score))).toBe(true);
        }
        const prefix = { prefixLastToken: true };
        expect(ranker.rank(db, "mos", 10, prefix)).toEqual(fresh.rank(db, "mos", 10, prefix));
      };
      put("a", "mosaic brass", "Mosaic");
      put("b", "mosaic green blue violet amber copper brass ochre");
      check(first);
      put("b", "brass");
      check(first);
      // A second worker catches up from the same immutable arrays in one batch.
      check(second);
      put("a", "mosaic " + "tile ".repeat(180));
      check(first);
      put("a", "mosaic");
      db.prepare("DELETE FROM chunks WHERE id='b'").run();
      put("c", "brass mosaic", "Brass");
      check(first);
      check(second);
      db.exec("DELETE FROM chunks");
      check(first);
      put("d", "mosaic brass mosaic");
      check(first);
      check(second);
    },
  );

  test("a nonempty build uses one length scale across immutable and newly arrived matches", () => {
    upsertChunks(db, [chunk({ id: "a", documentId: "a", content: "opal prism" })]);
    const warm = LexicalIndex.build(db);
    const original = warm.rank(db, "opal", 3)![0].score;
    upsertChunks(db, [
      chunk({ id: "b", documentId: "b", content: "opal prism" }),
      chunk({ id: "c", documentId: "c", content: "reference ".repeat(200) }),
    ]);
    expect(warm.rank(db, "opal", 3)?.map((r) => r.score)).toEqual([original, original]);
    // The original posting still contributes to the frequency estimate.
    // After a rewrite and deletions its estimate can exceed the corpus.
    db.exec("DELETE FROM chunks WHERE id IN ('b','c')");
    upsertChunks(db, [chunk({ id: "a", documentId: "a", content: "opal glass" })]);
    expect(warm.rank(db, "opal", 3)).toEqual(LexicalIndex.build(db).rank(db, "opal", 3));
  });

  test("finds words that only chunks written after the build contain", () => {
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "budget review" })]);
    const index = LexicalIndex.build(db);
    upsertChunks(db, [chunk({ id: "c2", documentId: "d2", content: "zephyr quokka invoice" })]);
    expect(index.rank(db, "zephyr", 10)!.map((r) => r.rowid)).toEqual([2]);
    expect(index.rank(db, "zep", 10, { prefixLastToken: true })!.map((r) => r.rowid)).toEqual([2]);
  });

  test("declines quoted phrases so FTS5 serves them", () => {
    seedCorpus(10);
    expect(LexicalIndex.build(db).rank(db, '"budget review"', 10)).toBeNull();
  });

  test("declines a word FTS5 reads as a phrase, like foo_bar", () => {
    seedCorpus(10);
    expect(LexicalIndex.build(db).rank(db, "budget_review notes", 10)).toBeNull();
  });

  test("with wordsOnly it scores a multi-token word's tokens and serves a quoted query", () => {
    seedCorpus(40);
    const index = LexicalIndex.build(db);
    const plain = index.rank(db, "budget review notes", 10);
    expect(plain?.length).toBeGreaterThan(0);
    expect(index.rank(db, "budget_review notes", 10, { wordsOnly: true })).toEqual(plain);
    expect(index.rank(db, '"budget review notes"', 10, { wordsOnly: true })).toEqual(plain);
    expect(index.rank(db, "budget review _ notes", 10, { wordsOnly: true })).toEqual(plain);
  });

  test("bm25Search hands wordsOnly to the ranker, which then serves what it would decline", () => {
    seedCorpus(40);
    const index = LexicalIndex.build(db);
    expect(bm25Search(db, "budget_review notes", {}, 10, { ranker: index }).ranker).toBe("fts5");
    const words = bm25Search(db, "budget_review notes", {}, 10, { ranker: index, wordsOnly: true });
    expect(words.ranker).toBe("memory");
    expect(words.candidates.map((c) => c.chunkRowid)).toEqual(
      bm25Search(db, "budget review notes", {}, 10, { ranker: index }).candidates.map(
        (c) => c.chunkRowid,
      ),
    );
  });

  test("follows a chunk rewritten in place: new words match, old words stop matching", () => {
    upsertChunks(db, [
      chunk({ id: "c1", documentId: "d1", content: "budget review" }),
      chunk({ id: "c2", documentId: "d2", content: "marathon training" }),
    ]);
    const index = LexicalIndex.build(db);
    // Same (document_id, chunk_index): an in-place update that keeps the rowid.
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "zephyr quokka" })]);
    expect(index.rank(db, "zephyr", 10)!.map((r) => r.rowid)).toEqual([1]);
    expect(index.rank(db, "budget", 10)).toEqual([]);
  });

  test("a reused rowid is ranked on its new text, not the deleted chunk's", () => {
    upsertChunks(db, [
      chunk({ id: "c1", documentId: "d1", content: "marathon training" }),
      chunk({ id: "c2", documentId: "d2", content: "budget review" }),
    ]);
    const index = LexicalIndex.build(db);
    db.prepare("DELETE FROM chunks WHERE id = 'c2'").run();
    upsertChunks(db, [chunk({ id: "c3", documentId: "d3", content: "zephyr quokka" })]);
    const reused = db
      .prepare<[], { rowid: number }>("SELECT rowid FROM chunks WHERE id = 'c3'")
      .get()!;
    expect(reused.rowid).toBe(2);
    expect(index.rank(db, "budget", 10)).toEqual([]);
    expect(index.rank(db, "zephyr", 10)!.map((r) => r.rowid)).toEqual([2]);
  });

  test("a query ranks every chunk written before it, however recently", () => {
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "budget review" })]);
    const index = LexicalIndex.build(db);
    expect(index.rank(db, "zephyr", 10)).toEqual([]);
    upsertChunks(db, [chunk({ id: "c2", documentId: "d2", content: "zephyr quokka" })]);
    expect(index.rank(db, "zephyr", 10)!.map((r) => r.rowid)).toEqual([2]);
    upsertChunks(db, [chunk({ id: "c3", documentId: "d3", content: "zephyr sighting" })]);
    expect(
      index
        .rank(db, "zephyr", 10)!
        .map((r) => r.rowid)
        .sort(),
    ).toEqual([2, 3]);
  });

  test("declines once the change log was pruned past its position", () => {
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "budget review" })]);
    const index = LexicalIndex.build(db);
    upsertChunks(db, [
      chunk({ id: "c2", documentId: "d2", content: "zephyr quokka" }),
      chunk({ id: "c3", documentId: "d3", content: "marathon training" }),
    ]);
    const first = db
      .prepare<[], { seq: number }>(
        "SELECT min(seq) AS seq FROM chunks_fts_changes WHERE chunk_rowid = 2",
      )
      .get()!;
    db.prepare("DELETE FROM chunks_fts_changes WHERE seq <= ?").run(first.seq);
    expect(index.rank(db, "zephyr", 10)).toBeNull();
    expect(index.rank(db, "budget", 10)).toBeNull();
  });

  test("a chunk deleted and never replaced stops matching", () => {
    upsertChunks(db, [
      chunk({ id: "c1", documentId: "d1", content: "budget review" }),
      chunk({ id: "c2", documentId: "d2", content: "budget forecast" }),
    ]);
    const index = LexicalIndex.build(db);
    db.prepare("DELETE FROM chunks WHERE id = 'c1'").run();
    expect(index.rank(db, "budget", 10)!.map((r) => r.rowid)).toEqual([2]);
  });

  test("a chunk rewritten twice between reads is ranked on its latest text", () => {
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "budget review" })]);
    const index = LexicalIndex.build(db);
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "zephyr draft" })]);
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "quokka final" })]);
    expect(index.rank(db, "zephyr", 10)).toEqual([]);
    expect(index.rank(db, "quokka", 10)!.map((r) => r.rowid)).toEqual([1]);
  });

  test("a chunk rewritten again after the ranker read its first rewrite drops the earlier text", () => {
    upsertChunks(db, [
      chunk({ id: "c1", documentId: "d1", content: "budget review" }),
      chunk({ id: "c2", documentId: "d2", content: "marathon training" }),
    ]);
    const index = LexicalIndex.build(db);
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "zephyr draft" })]);
    expect(index.rank(db, "zephyr", 10)!.map((r) => r.rowid)).toEqual([1]);
    // c1 now lives in the delta; the next rewrite must retire that copy.
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "quokka final" })]);
    expect(index.rank(db, "quokka", 10)!.map((r) => r.rowid)).toEqual([1]);
    expect(index.rank(db, "zephyr", 10)).toEqual([]);
    expect(index.rank(db, "zep", 10, { prefixLastToken: true })).toEqual([]);
    expect(index.stats(db)!.chunkCount()).toBe(2);
  });

  test("a chunk deleted after the ranker read its rewrite stops matching", () => {
    upsertChunks(db, [
      chunk({ id: "c1", documentId: "d1", content: "budget review" }),
      chunk({ id: "c2", documentId: "d2", content: "marathon training" }),
    ]);
    const index = LexicalIndex.build(db);
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "zephyr draft" })]);
    expect(index.rank(db, "zephyr", 10)!.map((r) => r.rowid)).toEqual([1]);
    db.prepare("DELETE FROM chunks WHERE id = 'c1'").run();
    expect(index.rank(db, "zephyr", 10)).toEqual([]);
    expect(index.rank(db, "budget", 10)).toEqual([]);
    expect(index.stats(db)!.chunkCount()).toBe(1);
  });

  test("a scheduling pause exhausts the query budget without losing pending changes", () => {
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "budget review" })]);
    const index = new LexicalIndex(LexicalIndex.build(db).data, {
      changesBatch: 1,
      changesBudgetMs: 25,
    });
    upsertChunks(db, [
      chunk({ id: "c2", documentId: "d2", content: "budget review" }),
      chunk({ id: "c3", documentId: "d3", content: "budget review" }),
    ]);
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_026);
    clock.mockImplementationOnce(() => 1_000);
    expect(index.rank(db, "budget", 10)).toBeNull();
    expect(index.follow(db, 25)).toBe(false);
    expect(
      index
        .rank(db, "budget", 10)!
        .map((row) => row.rowid)
        .sort(),
    ).toEqual([1, 2, 3]);
  });

  test("past its time budget it declines, then resumes where it stopped", () => {
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "budget review" })]);
    const index = new LexicalIndex(LexicalIndex.build(db).data, {
      changesBatch: 1,
      changesBudgetMs: -1,
    });
    upsertChunks(db, [
      chunk({ id: "c2", documentId: "d2", content: "zephyr one" }),
      chunk({ id: "c3", documentId: "d3", content: "zephyr two" }),
    ]);
    // One change applied per query; FTS5 answers until the ranker has caught up.
    expect(index.rank(db, "zephyr", 10)).toBeNull();
    let ranked = index.rank(db, "zephyr", 10);
    for (let i = 0; ranked === null && i < 5; i++) ranked = index.rank(db, "zephyr", 10);
    expect(ranked!.map((r) => r.rowid).sort()).toEqual([2, 3]);
  });

  test("declines until the next build once its delta passes the memory cap", () => {
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "budget review" })]);
    const index = new LexicalIndex(LexicalIndex.build(db).data, { maxDeltaPostings: 3 });
    upsertChunks(db, [chunk({ id: "c2", documentId: "d2", content: "one two three four" })]);
    expect(index.rank(db, "budget", 10)).toBeNull();
    expect(index.rank(db, "budget", 10)).toBeNull();
  });

  test("raises one alert as its delta passes the rebuild threshold, and one when it gives up", () => {
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "budget review" })]);
    const alerts: LexicalIndexAlert[] = [];
    const built = LexicalIndex.build(db).data;
    const index = new LexicalIndex(built, {
      maxDeltaPostings: 8,
      rebuildAtDeltaFraction: 0.5,
      onAlert: (a) => alerts.push(a),
    });
    upsertChunks(db, [chunk({ id: "c2", documentId: "d2", content: "zephyr quokka" })]);
    expect(index.rank(db, "zephyr", 10)!.map((r) => r.rowid)).toEqual([2]);
    expect(alerts).toEqual([]);

    // Five more postings: past half the cap, still under it — the ranker serves and asks.
    upsertChunks(db, [
      chunk({ id: "c3", documentId: "d3", content: "marathon training invoice studio northstar" }),
    ]);
    expect(index.rank(db, "marathon", 10)!.map((r) => r.rowid)).toEqual([3]);
    expect(index.rank(db, "zephyr", 10)!.map((r) => r.rowid)).toEqual([2]);
    expect(alerts).toEqual([
      {
        reason: "delta-filling",
        changeSeq: built.changeSeq,
        appliedSeq: expect.any(Number),
        livePostings: 7,
        maxDeltaPostings: 8,
        deltaChunks: 2,
      },
    ]);

    upsertChunks(db, [chunk({ id: "c4", documentId: "d4", content: "café résumé" })]);
    expect(index.rank(db, "budget", 10)).toBeNull();
    expect(index.rank(db, "budget", 10)).toBeNull();
    expect(index.follow(db, 25)).toBe(false);
    expect(alerts.map((a) => a.reason)).toEqual(["delta-filling", "delta-full"]);
    expect(alerts[1]).toMatchObject({ livePostings: 9, maxDeltaPostings: 8, deltaChunks: 3 });
  });

  test("raises one alert when the change log was pruned past it, naming both positions", () => {
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "budget review" })]);
    const alerts: LexicalIndexAlert[] = [];
    const built = LexicalIndex.build(db).data;
    const index = new LexicalIndex(built, { onAlert: (a) => alerts.push(a) });
    upsertChunks(db, [
      chunk({ id: "c2", documentId: "d2", content: "zephyr quokka" }),
      chunk({ id: "c3", documentId: "d3", content: "marathon training" }),
    ]);
    const kept = db
      .prepare<[], { seq: number }>("SELECT max(seq) AS seq FROM chunks_fts_changes")
      .get()!.seq;
    db.prepare("DELETE FROM chunks_fts_changes WHERE seq < ?").run(kept);
    expect(index.rank(db, "budget", 10)).toBeNull();
    expect(index.rank(db, "budget", 10)).toBeNull();
    expect(alerts).toEqual([
      {
        reason: "log-pruned",
        changeSeq: built.changeSeq,
        appliedSeq: built.changeSeq,
        oldestSeq: kept,
      },
    ]);
  });

  test("an alert listener that throws never fails the query that tripped it", () => {
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "budget review" })]);
    const index = new LexicalIndex(LexicalIndex.build(db).data, {
      maxDeltaPostings: 4,
      onAlert: () => {
        throw new Error("listener broke");
      },
    });
    upsertChunks(db, [chunk({ id: "c2", documentId: "d2", content: "zephyr quokka marathon" })]);
    expect(index.rank(db, "zephyr", 10)!.map((r) => r.rowid)).toEqual([2]);
  });

  test("a chunk rewritten over and over holds only its latest text and never fills the delta", () => {
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "budget review" })]);
    const index = new LexicalIndex(LexicalIndex.build(db).data, {
      maxDeltaPostings: 10,
      deltaCompactMinRetired: 0,
    });
    for (let i = 0; i < 50; i++) {
      upsertChunks(db, [chunk({ id: "c2", documentId: "d2", content: `zephyr quokka draft${i}` })]);
      expect(index.rank(db, "zephyr", 10)!.map((r) => r.rowid)).toEqual([2]);
    }
    expect(index.rank(db, "draft49", 10)!.map((r) => r.rowid)).toEqual([2]);
    expect(index.rank(db, "draft48", 10)).toEqual([]);
    // Only the latest copy's three postings are held, plus at most as many retired.
    const delta = (
      index as unknown as { live: { delta: { postingCount: number; rowids: number[] } } }
    ).live.delta;
    expect(delta.postingCount).toBeLessThanOrEqual(6);
    expect(delta.rowids.length).toBeLessThanOrEqual(2);
  });

  test("compacting the delta leaves every ranking and score unchanged", () => {
    seedCorpus(80);
    const data = LexicalIndex.build(db).data;
    const compacting = new LexicalIndex(data, { deltaCompactMinRetired: 0 });
    const keeping = new LexicalIndex(data, { deltaCompactMinRetired: Infinity });
    let seed = 11;
    const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
    const pick = <T>(list: readonly T[]) => list[Math.floor(rnd() * list.length)];
    for (let step = 0; step < 120; step++) {
      const n = Math.floor(rnd() * 12);
      if (rnd() < 0.2) {
        db.prepare("DELETE FROM chunks WHERE id = ?").run(`c${n}`);
      } else {
        upsertChunks(db, [
          chunk({
            id: `c${n}`,
            documentId: `d${n}`,
            content: Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => pick(WORDS)).join(" "),
            title: pick(WORDS),
          }),
        ]);
      }
      if (step % 4 !== 3) continue;
      for (const query of ["budget", "the budget review", "marathon training notes", "cafe"]) {
        expect(compacting.rank(db, query, 50), `step ${step}, "${query}"`).toEqual(
          keeping.rank(db, query, 50),
        );
      }
      expect(compacting.rank(db, "ru", 50, { prefixLastToken: true })).toEqual(
        keeping.rank(db, "ru", 50, { prefixLastToken: true }),
      );
      expect(compacting.stats(db)!.documentFrequency("budget")).toBe(
        keeping.stats(db)!.documentFrequency("budget"),
      );
    }
  });

  test("a ranker behind after its query budget declines, and follow catches it up between queries", () => {
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "budget review" })]);
    const index = new LexicalIndex(LexicalIndex.build(db).data, {
      changesBatch: 1,
      changesBudgetMs: -1,
    });
    upsertChunks(db, [
      chunk({ id: "c2", documentId: "d2", content: "zephyr one" }),
      chunk({ id: "c3", documentId: "d3", content: "zephyr two" }),
      chunk({ id: "c4", documentId: "d4", content: "zephyr three" }),
    ]);
    // One change applied within the query's budget, two left: FTS5 answers.
    expect(index.rank(db, "zephyr", 10)).toBeNull();
    let follows = 0;
    while (index.follow(db, -1) && follows < 10) follows++;
    expect(follows).toBeGreaterThan(0);
    expect(index.follow(db, -1)).toBe(false);
    // Current as of this moment, so the query reads no log and ranks every change.
    expect(index.rank(db, "zephyr", 10)!.map((r) => r.rowid)).toEqual([2, 3, 4]);
  });

  test("follow stops at a pruned log and the ranker declines from then on", () => {
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "budget review" })]);
    const index = LexicalIndex.build(db);
    upsertChunks(db, [
      chunk({ id: "c2", documentId: "d2", content: "zephyr quokka" }),
      chunk({ id: "c3", documentId: "d3", content: "marathon training" }),
    ]);
    db.prepare(
      "DELETE FROM chunks_fts_changes WHERE seq <= (SELECT seq FROM chunks_fts_changes WHERE chunk_rowid = 2)",
    ).run();
    expect(index.follow(db, 25)).toBe(false);
    expect(index.declined).toBe(true);
    expect(index.rank(db, "budget", 10)).toBeNull();
  });

  test("on a handle holding a snapshot, changes appear when the snapshot moves", () => {
    upsertChunks(db, [chunk({ id: "c1", documentId: "d1", content: "budget review" })]);
    const path = db.name;
    const reader = openIndexDb(path, { readonly: true, mmapBytes: 0 });
    try {
      // As the gateway's snapshot handle does: TEMP storage set before the snapshot opens.
      reader.exec("PRAGMA temp_store = MEMORY");
      reader.exec("BEGIN");
      const index = LexicalIndex.build(reader);
      upsertChunks(db, [chunk({ id: "c2", documentId: "d2", content: "zephyr quokka" })]);
      expect(index.rank(reader, "zephyr", 10)).toEqual([]);
      reader.exec("COMMIT; BEGIN");
      expect(index.rank(reader, "zephyr", 10)!.map((r) => r.rowid)).toEqual([2]);
    } finally {
      reader.exec("COMMIT");
      reader.close();
    }
  });

  test("a type-ahead prefix folds case and diacritics as the index does", () => {
    upsertChunks(db, [
      chunk({ id: "c1", documentId: "d1", content: "Café review" }),
      chunk({ id: "c2", documentId: "d2", content: "budget forecast" }),
    ]);
    const index = LexicalIndex.build(db);
    expect(index.rank(db, "CAFÉ", 10, { prefixLastToken: true })!.map((r) => r.rowid)).toEqual([1]);
    expect(index.rank(db, "Caf", 10, { prefixLastToken: true })!.map((r) => r.rowid)).toEqual([1]);
  });

  test("operator words and repeated words score as FTS5 scores them", () => {
    seedCorpus(300);
    const index = LexicalIndex.build(db);
    for (const query of [
      "budget AND review",
      "budget budget",
      "NOT marathon OR notes",
      "café NEAR résumé",
    ]) {
      const viaFts = bm25Search(db, query, {}, 30).candidates;
      const viaMemory = bm25Search(db, query, {}, 30, { ranker: index });
      expect(viaMemory.ranker).toBe("memory");
      expect(viaMemory.candidates.map((c) => c.chunkRowid)).toEqual(
        viaFts.map((c) => c.chunkRowid),
      );
    }
  });

  test.each([
    { compaction: "at its default threshold", deltaCompactMinRetired: undefined },
    { compaction: "whenever retired postings outnumber live ones", deltaCompactMinRetired: 0 },
  ])(
    "matches what FTS5 matches through a seeded stream of inserts, rewrites and deletes, compacting $compaction",
    ({ deltaCompactMinRetired }) => {
      // Ranking parity is independent of host scheduling. Budget exhaustion
      // has its own controlled-clock coverage.
      const clock = Date.now();
      vi.spyOn(Date, "now").mockReturnValue(clock);
      const vocabulary = [
        "budget",
        "review",
        "marathon",
        "training",
        "invoice",
        "studio",
        "northstar",
        "zephyr",
        "quokka",
        "notes",
      ];
      let seed = 20_261_027;
      const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
      const pick = <T>(list: readonly T[]) => list[Math.floor(rnd() * list.length)];
      const text = () => Array.from({ length: 1 + Math.floor(rnd() * 6) }, () => pick(vocabulary));
      const write = (n: number) =>
        upsertChunks(db, [
          chunk({
            id: `c${n}`,
            documentId: `d${n}`,
            content: text().join(" "),
            title: pick(vocabulary),
          }),
        ]);
      const live: number[] = [];
      let next = 0;
      for (; next < 40; next++) {
        write(next);
        live.push(next);
      }
      // Small batches, so one chunk's changes often straddle reads.
      const index = new LexicalIndex(LexicalIndex.build(db).data, {
        changesBatch: 3,
        deltaCompactMinRetired,
      });
      const viaFts = (match: string) =>
        db
          .prepare<[string], { rowid: number }>(
            "SELECT rowid FROM chunks_fts WHERE chunks_fts MATCH ? ORDER BY rowid",
          )
          .all(match)
          .map((r) => r.rowid);
      const viaMemory = (query: string, opts?: { prefixLastToken?: boolean }) =>
        index
          .rank(db, query, 1_000, opts)!
          .map((r) => r.rowid)
          .sort((a, b) => a - b);

      for (let step = 0; step < 300; step++) {
        const op = rnd();
        if (op < 0.3 || live.length === 0) {
          write(next);
          live.push(next++);
        } else if (op < 0.75) {
          write(pick(live));
        } else {
          const [n] = live.splice(Math.floor(rnd() * live.length), 1);
          db.prepare("DELETE FROM chunks WHERE id = ?").run(`c${n}`);
        }
        if (step % 5 !== 4) continue;
        for (const word of vocabulary) {
          expect(viaMemory(word), `step ${step}, "${word}"`).toEqual(viaFts(`"${word}"`));
        }
        for (const prefix of ["mar", "qu", "st"]) {
          expect(viaMemory(prefix, { prefixLastToken: true }), `step ${step}, ${prefix}*`).toEqual(
            viaFts(`"${prefix}"*`),
          );
        }
        expect(index.stats(db)!.chunkCount(), `step ${step}`).toBe(live.length);
      }

      const rebuilt = LexicalIndex.build(db);
      for (const query of ["budget", "zephyr quokka", "marathon training notes"]) {
        const match = query
          .split(" ")
          .map((w) => `"${w}"`)
          .join(" OR ");
        const expected = ftsTop(match, 1_000);
        const actual = rebuilt.rank(db, query, 1_000)!;
        expect(actual.map((r) => r.rowid)).toEqual(expected.map((r) => r.rowid));
        actual.forEach((r, i) => expect(r.score).toBeCloseTo(expected[i].score, 6));
      }
    },
  );
});

describe("bm25Search — type-ahead prefixes", () => {
  test("a prefix that spells an operator word completes on both engines", () => {
    upsertChunks(db, [
      chunk({ id: "c1", documentId: "order", content: "order confirmation for the studio" }),
      chunk({ id: "c2", documentId: "android", content: "android release checklist" }),
      chunk({ id: "c3", documentId: "notes", content: "quarterly notes" }),
      chunk({ id: "c4", documentId: "nearby", content: "nearby cafés" }),
      chunk({ id: "c5", documentId: "budget", content: "budget review" }),
    ]);
    const index = LexicalIndex.build(db);
    const cases: [string, string[]][] = [
      ["or", ["order"]],
      ["and", ["android"]],
      ["not", ["notes"]],
      ["near", ["nearby"]],
      ["budget NOT and", ["android", "budget"]],
    ];
    for (const [typed, expected] of cases) {
      const opts = { prefixLastToken: true, commonTokenThreshold: 0.5 };
      const viaFts = bm25Search(db, typed, {}, 10, opts);
      const viaMemory = bm25Search(db, typed, {}, 10, { ...opts, ranker: index });
      expect(viaMemory.ranker).toBe("memory");
      expect(viaFts.candidates.map((c) => c.documentId).sort()).toEqual(expected);
      expect(viaMemory.candidates.map((c) => c.chunkRowid)).toEqual(
        viaFts.candidates.map((c) => c.chunkRowid),
      );
    }
  });
});

describe("bm25Search — rank-first", () => {
  const NO_SOURCE = { sourceIds: ["absent"] };

  /** The answer by definition: every match joined to its row, filtered, then sorted. */
  const joinEveryMatch = (match: string, where: string) =>
    db
      .prepare<[string], { rowid: number; score: number }>(
        `SELECT c.rowid, -bm25(chunks_fts, 1.0, 2.0) AS score
           FROM chunks_fts JOIN chunks c ON c.rowid = chunks_fts.rowid
          WHERE chunks_fts MATCH ? AND ${where}
          ORDER BY bm25(chunks_fts, 1.0, 2.0), c.rowid LIMIT 50`,
      )
      .all(match);

  test("returns the same candidates as joining every match first", () => {
    seedCorpus(600);
    const rankFirst = bm25Search(db, "the budget review", {}, 50).candidates;
    const joined = joinEveryMatch("the OR budget OR review", "1");
    expect(rankFirst.map((c) => c.chunkRowid)).toEqual(joined.map((r) => r.rowid));
    expect(rankFirst.map((c) => c.score)).toEqual(joined.map((r) => r.score));
  });

  test.each<[string, (n: number) => boolean, { sourceIds?: string[] }]>([
    ["a few documents", (n: number) => n % 97 === 5, {}],
    ["half the corpus", (n: number) => n % 2 === 0, {}],
    ["documents with nothing in the source asked for", (n: number) => n % 97 === 5, NO_SOURCE],
    ["half the corpus and a source", (n: number) => n % 2 === 0, { sourceIds: ["notes"] }],
  ])("a person's documents rank the same through either ranker: %s", (_, keep, filters) => {
    seedCorpus(1500);
    const index = LexicalIndex.build(db);
    // Written after the build, so ranked from the delta.
    upsertChunks(db, [
      chunk({ id: "late-in", documentId: "late-in", content: "budget review budget" }),
      chunk({ id: "late-out", documentId: "late-out", content: "budget review budget" }),
    ]);
    const documentIds = db
      .prepare<[], string>("SELECT document_id FROM chunks ORDER BY rowid")
      .pluck()
      .all()
      .filter((id, i) => id === "late-in" || (id !== "late-out" && keep(i)));
    const wanted = documentIds.map((id) => `'${id}'`).join(",");
    const source = filters.sourceIds ? ` AND c.source_id = '${filters.sourceIds[0]}'` : "";
    const joined = joinEveryMatch("budget OR review", `c.document_id IN (${wanted})${source}`);
    for (const ranker of [undefined, index]) {
      const found = bm25Search(db, "budget review", filters, 50, { documentIds, ranker });
      expect(found.ranker).toBe(ranker ? "memory" : "fts5");
      expect(found.candidates.map((c) => c.chunkRowid)).toEqual(joined.map((r) => r.rowid));
      found.candidates.forEach((c, i) => expect(c.score).toBeCloseTo(joined[i].score, 6));
    }
  });

  test("widens the ranked window when a filter rejects most of it", () => {
    seedCorpus(2000);
    const index = LexicalIndex.build(db);
    const { candidates } = bm25Search(db, "budget", { sourceIds: ["notes"] }, 50, {
      ranker: index,
    });
    const expected = db
      .prepare<[], { rowid: number }>(
        `SELECT c.rowid FROM chunks_fts JOIN chunks c ON c.rowid = chunks_fts.rowid
         WHERE chunks_fts MATCH 'budget' AND c.source_id = 'notes'
         ORDER BY bm25(chunks_fts, 1.0, 2.0), c.rowid LIMIT 50`,
      )
      .all();
    expect(candidates.map((c) => c.chunkRowid)).toEqual(expected.map((r) => r.rowid));
  });

  test("uses the lexical ranker when one is supplied, and FTS5 when it declines", () => {
    seedCorpus(50);
    const calls: string[] = [];
    const declining: LexicalRanker = {
      rules: VERSION_0,
      rank: (_db, q) => {
        calls.push(q);
        return null;
      },
    };
    const viaFts = bm25Search(db, "budget", {}, 10).candidates;
    expect(bm25Search(db, "budget", {}, 10, { ranker: declining }).candidates).toEqual(viaFts);
    expect(calls).toEqual(["budget"]);

    const index = LexicalIndex.build(db);
    expect(
      bm25Search(db, "budget", {}, 10, { ranker: index }).candidates.map((c) => c.chunkRowid),
    ).toEqual(viaFts.map((c) => c.chunkRowid));
  });

  test("asks the ranker for wider windows, then answers filter-first", () => {
    seedCorpus(40);
    const windows: number[] = [];
    // Ranks rowids that do not exist, so no window ever yields enough rows.
    const phantom: LexicalRanker = {
      rules: VERSION_0,
      rank: (_db, _q, k) => {
        windows.push(k);
        return Array.from({ length: k }, (_, i) => ({ rowid: 1_000_000 + i, score: k - i }));
      },
    };
    const viaFts = bm25Search(db, "budget", {}, 10).candidates;
    const result = bm25Search(db, "budget", {}, 10, { ranker: phantom });
    expect(windows).toEqual([200, 1_600, 12_800, 25_000]);
    expect(result.candidates.map((c) => c.chunkRowid)).toEqual(viaFts.map((c) => c.chunkRowid));

    const documentIds = ["d3", "d5"];
    const restricted = bm25Search(db, "budget", {}, 10, {
      ranker: { ...phantom, rules: LexicalIndex.build(db).rules },
      documentIds,
    });
    expect(restricted.ranker).toBe("memory");
    expect(restricted.candidates.map((c) => c.chunkRowid)).toEqual(
      bm25Search(db, "budget", {}, 10, { documentIds }).candidates.map((c) => c.chunkRowid),
    );
    expect(new Set(restricted.candidates.map((c) => c.documentId))).toEqual(new Set(documentIds));
  });

  test("a large limit starts from a proportionally larger window", () => {
    seedCorpus(40);
    const windows: number[] = [];
    const recording: LexicalRanker = {
      rules: VERSION_0,
      rank: (_db, _q, k) => {
        windows.push(k);
        return [];
      },
    };
    bm25Search(db, "budget", {}, 300, { ranker: recording });
    expect(windows).toEqual([1_200]);
  });

  test("a tag filter with other predicates finds what FTS5 finds", () => {
    let seed = 11;
    const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
    const pick = () => WORDS[Math.floor(rnd() ** 2 * WORDS.length)];
    const types = ["email", "note", "knowledge"];
    const tagSets = [[], ["urgent"], ["urgent", "travel"], ["travel"]];
    upsertChunks(
      db,
      Array.from({ length: 300 }, (_, i) =>
        chunk({
          id: `t${i}`,
          documentId: `td${i}`,
          content: Array.from({ length: 5 + Math.floor(rnd() * 30) }, pick).join(" "),
          title: pick(),
          sourceId: i % 3 === 0 ? "notes" : "gmail",
          documentType: types[i % types.length],
          sourceCreatedAt: `2026-0${1 + (i % 6)}-15T00:00:00Z`,
          tags: tagSets[i % tagSets.length],
        }),
      ),
    );
    const index = LexicalIndex.build(db);
    const filterCases = [
      { tags: ["urgent"], documentTypes: ["knowledge"] },
      { tags: ["travel"], sourceIds: ["notes"] },
      { tags: ["urgent"], dateFrom: "2026-03-01", dateTo: "2026-04-30" },
      { tags: ["urgent", "travel"], documentTypes: ["email", "note"], sourceIds: ["gmail"] },
    ];
    for (const query of ["budget", "review notes", "quarterly budget review"]) {
      for (const f of filterCases) {
        const filters = { ...f, includeHidden: true };
        const memory = bm25Search(db, query, filters, 20, { ranker: index });
        const fts = bm25Search(db, query, filters, 20);
        const label = `${query} ${JSON.stringify(f)}`;
        expect(memory.ranker, label).toBe("memory");
        expect(memory.candidates.length, label).toBeGreaterThan(0);
        expect(memory.candidates.map((c) => c.chunkRowid).sort(), label).toEqual(
          fts.candidates.map((c) => c.chunkRowid).sort(),
        );
      }
    }
  });

  test("a tag filter still narrows the ranking by the predicates a ranker can apply", () => {
    seedCorpus(40);
    const asked: { k: number; filter: unknown }[] = [];
    const recording: LexicalRanker = {
      rules: VERSION_0,
      rank: (_db, _q, k, opts) => {
        asked.push({ k, filter: opts?.filter });
        return [];
      },
    };
    const result = bm25Search(
      db,
      "budget",
      { documentTypes: ["email"], sourceIds: ["notes"], tags: ["urgent"], includeHidden: true },
      10,
      { ranker: recording },
    );
    expect(asked).toEqual([{ k: 200, filter: { documentTypes: ["email"], sourceIds: ["notes"] } }]);
    expect(result).toMatchObject({ candidates: [], ranker: "memory" });
    asked.length = 0;
    bm25Search(db, "budget", { tags: ["urgent"], includeHidden: true }, 10, { ranker: recording });
    expect(asked).toEqual([{ k: 200, filter: undefined }]);
  });

  test("a ranker that throws hands the query to FTS5", () => {
    seedCorpus(40);
    const failing: LexicalRanker = {
      rules: VERSION_0,
      rank: () => {
        throw new Error("simulated ranker failure");
      },
    };
    const result = bm25Search(db, "budget", {}, 10, { ranker: failing });
    expect(result.ranker).toBe("fts5");
    expect(result.candidates.map((c) => c.chunkRowid)).toEqual(
      bm25Search(db, "budget", {}, 10).candidates.map((c) => c.chunkRowid),
    );
  });

  test("filters, dates and pending purges give the same answer through either ranker", () => {
    seedCorpus(500);
    enqueueDocumentIndexPurge(db, "d3", true);
    enqueueDocumentIndexPurge(db, "d8", true);
    const index = LexicalIndex.build(db);
    const cases: Parameters<typeof bm25Search>[2][] = [
      {},
      { sourceIds: ["notes"] },
      { dateFrom: "2026-03-01", dateTo: "2026-03-31" },
      { documentTypes: ["email"] },
    ];
    for (const filters of cases) {
      const viaFts = bm25Search(db, "budget review", filters, 50);
      const viaMemory = bm25Search(db, "budget review", filters, 50, { ranker: index });
      expect(viaMemory.ranker).toBe("memory");
      expect(viaMemory.candidates.map((c) => c.chunkRowid)).toEqual(
        viaFts.candidates.map((c) => c.chunkRowid),
      );
      expect(viaMemory.candidates.some((c) => c.documentId === "d3" || c.documentId === "d8")).toBe(
        false,
      );
    }
  });

  test("drops the same common words as FTS5 ranking, from the ranker's own statistics", () => {
    seedCorpus(400);
    upsertChunks(
      db,
      [0, 1, 2].map((i) =>
        chunk({ id: `z${i}`, documentId: `z${i}`, content: `zephyr quokka the budget ${i}` }),
      ),
    );
    const index = LexicalIndex.build(db);
    const viaFts = bm25Search(db, "the budget zephyr", {}, 50, { commonTokenThreshold: 0.1 });
    const viaMemory = bm25Search(db, "the budget zephyr", {}, 50, {
      commonTokenThreshold: 0.1,
      ranker: index,
    });
    expect(viaFts.droppedTokens.length).toBeGreaterThan(0);
    expect(viaMemory.droppedTokens).toEqual(viaFts.droppedTokens);
    expect(viaMemory.ranker).toBe("memory");
    expect(viaMemory.candidates.map((c) => c.chunkRowid)).toEqual(
      viaFts.candidates.map((c) => c.chunkRowid),
    );
  });

  test("the first query after writes drops common words by the counts it ranks with", () => {
    upsertChunks(db, [
      ...[0, 1, 2, 3].map((i) =>
        chunk({ id: `b${i}`, documentId: `b${i}`, content: `budget review ${i}` }),
      ),
      chunk({ id: "m0", documentId: "m0", content: "marathon training" }),
      chunk({ id: "m1", documentId: "m1", content: "studio invoice" }),
    ]);
    const index = LexicalIndex.build(db);
    const opts = { commonTokenThreshold: 0.5 };
    // 6 chunks, cutoff 3: "budget" (4) is common, "quokka" (0) is not.
    expect(
      bm25Search(db, "budget quokka", {}, 50, { ...opts, ranker: index }).droppedTokens,
    ).toEqual(["budget"]);

    // 14 chunks, cutoff 7: now "quokka" (8) is the common word and "budget" (4) is not.
    upsertChunks(
      db,
      [0, 1, 2, 3, 4, 5, 6, 7].map((i) =>
        chunk({ id: `q${i}`, documentId: `q${i}`, content: `quokka sighting ${i}` }),
      ),
    );
    const viaMemory = bm25Search(db, "budget quokka", {}, 50, { ...opts, ranker: index });
    const viaFts = bm25Search(db, "budget quokka", {}, 50, opts);
    expect(viaMemory.ranker).toBe("memory");
    expect(viaFts.droppedTokens).toEqual(["quokka"]);
    expect(viaMemory.droppedTokens).toEqual(viaFts.droppedTokens);
    expect(viaMemory.candidates.map((c) => c.chunkRowid)).toEqual(
      viaFts.candidates.map((c) => c.chunkRowid),
    );
  });

  test("a ranker that cannot catch up leaves the common-word filter to FTS5 too", () => {
    upsertChunks(db, [
      ...[0, 1, 2, 3].map((i) =>
        chunk({ id: `b${i}`, documentId: `b${i}`, content: `budget review ${i}` }),
      ),
      chunk({ id: "m0", documentId: "m0", content: "marathon training" }),
      chunk({ id: "m1", documentId: "m1", content: "studio invoice" }),
    ]);
    const index = new LexicalIndex(LexicalIndex.build(db).data, {
      changesBatch: 1,
      changesBudgetMs: -1,
    });
    upsertChunks(
      db,
      [0, 1, 2, 3, 4, 5, 6, 7].map((i) =>
        chunk({ id: `q${i}`, documentId: `q${i}`, content: `quokka sighting ${i}` }),
      ),
    );
    const opts = { commonTokenThreshold: 0.5 };
    const behind = bm25Search(db, "budget quokka", {}, 50, { ...opts, ranker: index });
    const viaFts = bm25Search(db, "budget quokka", {}, 50, opts);
    expect(behind.ranker).toBe("fts5");
    expect(behind.droppedTokens).toEqual(["quokka"]);
    expect(behind.candidates.map((c) => c.chunkRowid)).toEqual(
      viaFts.candidates.map((c) => c.chunkRowid),
    );
  });

  test("a quoted phrase goes to FTS5 even with the in-memory ranker attached", () => {
    seedCorpus(60);
    const index = LexicalIndex.build(db);
    const result = bm25Search(db, '"budget review"', {}, 10, { ranker: index });
    expect(result.ranker).toBe("fts5");
    expect(result.candidates.map((c) => c.chunkRowid)).toEqual(
      bm25Search(db, '"budget review"', {}, 10).candidates.map((c) => c.chunkRowid),
    );
  });

  test("skips ranked rowids that no longer exist", () => {
    seedCorpus(30);
    const index = LexicalIndex.build(db);
    db.prepare("DELETE FROM chunks WHERE id = 'c0'").run();
    const { candidates } = bm25Search(db, "budget", {}, 50, { ranker: index });
    expect(candidates.some((c) => c.documentId === "d0")).toBe(false);
  });
});

/** A corpus spread over sources, types and dates, with dates in several text formats. */
function seedVariedCorpus(count: number): void {
  let seed = 11;
  const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
  const pick = () => WORDS[Math.floor(rnd() ** 2 * WORDS.length)];
  const sources = ["gmail", "gmail", "gmail", "drive", "notes", "calendar"];
  const types = ["email", "email", "file", "note", "event", null];
  const formats = [
    (day: number) => `2026-03-${String(day).padStart(2, "0")}T09:15:00Z`,
    (day: number) => `2026-03-${String(day).padStart(2, "0")}T00:00:00.000Z`,
    (day: number) => `2026-03-${String(day).padStart(2, "0")}`,
    (day: number) => `2026-03-${String(day).padStart(2, "0")}T23:59:59.999Z`,
  ];
  const rows: ChunkUpsertInput[] = [];
  for (let i = 0; i < count; i++) {
    const day = 1 + Math.floor(rnd() * 28);
    rows.push(
      chunk({
        id: `v${i}`,
        documentId: `v${i}`,
        content: Array.from({ length: 5 + Math.floor(rnd() * 30) }, pick).join(" "),
        title: pick(),
        sourceId: sources[Math.floor(rnd() * sources.length)],
        documentType: types[Math.floor(rnd() * types.length)] as string,
        sourceCreatedAt: formats[i % formats.length](day),
      }),
    );
  }
  upsertChunks(db, rows);
}

/** A ranker that records the windows it is asked for. */
function recording(index: LexicalIndex): { ranker: LexicalRanker; windows: number[] } {
  const windows: number[] = [];
  return {
    windows,
    ranker: {
      rules: index.rules,
      rank: (d, q, k, opts) => {
        windows.push(k);
        return index.rank(d, q, k, opts);
      },
      stats: (d) => index.stats(d),
    },
  };
}

const FILTER_CASES: Parameters<typeof bm25Search>[2][] = [
  { sourceIds: ["notes"] },
  { sourceIds: ["drive", "calendar"] },
  { documentTypes: ["note"] },
  { documentTypes: ["email", "event"] },
  { dateFrom: "2026-03-10" },
  { dateTo: "2026-03-10" },
  { dateFrom: "2026-03-10T00:00:00.000Z", dateTo: "2026-03-12" },
  { dateFrom: "2026-03-05T09:15:00Z", dateTo: "2026-03-05T09:15:00Z" },
  { sourceIds: ["gmail"], documentTypes: ["file"], dateFrom: "2026-03-20" },
  { dateFrom: "2026-04-01" },
];

describe("LexicalIndex — filters applied while scoring", () => {
  test("a filtered query ranks exactly what joining every match first returns", () => {
    seedVariedCorpus(1500);
    const index = LexicalIndex.build(db);
    expect(index.data.attributes).toBeDefined();
    for (const filters of FILTER_CASES) {
      for (const query of ["budget", "the review", "meeting notes"]) {
        const viaFts = bm25Search(db, query, filters, 50);
        const viaMemory = bm25Search(db, query, filters, 50, { ranker: index });
        expect(viaMemory.ranker).toBe("memory");
        expect(viaMemory.candidates.map((c) => c.chunkRowid)).toEqual(
          viaFts.candidates.map((c) => c.chunkRowid),
        );
        for (const [i, c] of viaMemory.candidates.entries()) {
          expect(c.score).toBeCloseTo(viaFts.candidates[i].score, 9);
        }
      }
    }
  });

  test("a filter that admits few chunks needs one window, not a widening search", () => {
    seedVariedCorpus(3000);
    const { ranker, windows } = recording(LexicalIndex.build(db));
    const filters = { sourceIds: ["notes"], dateFrom: "2026-03-26" };
    const viaMemory = bm25Search(db, "the", filters, 50, { ranker });
    expect(windows).toEqual([200]);
    expect(viaMemory.candidates.length).toBeGreaterThan(0);
    expect(viaMemory.candidates.map((c) => c.chunkRowid)).toEqual(
      bm25Search(db, "the", filters, 50).candidates.map((c) => c.chunkRowid),
    );
  });

  test("dates compare as SQLite compares the text, whatever the format", () => {
    upsertChunks(db, [
      chunk({ id: "a", documentId: "a", content: "invoice", sourceCreatedAt: "2026-03-10" }),
      chunk({
        id: "b",
        documentId: "b",
        content: "invoice",
        sourceCreatedAt: "2026-03-10T00:00:00Z",
      }),
      chunk({
        id: "c",
        documentId: "c",
        content: "invoice",
        sourceCreatedAt: "2026-03-10T00:00:00.000Z",
      }),
      chunk({
        id: "d",
        documentId: "d",
        content: "invoice",
        sourceCreatedAt: "2026-03-11T09:30:00+02:00",
      }),
      chunk({
        id: "e",
        documentId: "e",
        content: "invoice",
        sourceCreatedAt: "2026-03-09T23:59:59Z",
      }),
    ]);
    const index = LexicalIndex.build(db);
    const cases: Parameters<typeof bm25Search>[2][] = [
      { dateFrom: "2026-03-10T00:00:00Z" },
      { dateFrom: "2026-03-10T00:00:00.000Z" },
      { dateTo: "2026-03-10" },
      { dateTo: "2026-03-10T00:00:00Z" },
      { dateFrom: "2026-03-10", dateTo: "2026-03-10T00:00:00.000Z" },
    ];
    for (const filters of cases) {
      const viaMemory = bm25Search(db, "invoice", filters, 10, { ranker: index });
      const viaFts = bm25Search(db, "invoice", filters, 10);
      expect(new Set(viaMemory.candidates.map((c) => c.documentId))).toEqual(
        new Set(viaFts.candidates.map((c) => c.documentId)),
      );
    }
  });

  test("a chunk moved to another source or re-dated after the build is filtered on its new values", () => {
    seedVariedCorpus(400);
    const index = LexicalIndex.build(db);
    upsertChunks(db, [
      chunk({
        id: "late",
        documentId: "late",
        content: "zephyr budget",
        sourceId: "drive",
        sourceCreatedAt: "2026-03-02T08:00:00Z",
      }),
    ]);
    expect(
      bm25Search(db, "zephyr", { sourceIds: ["drive"] }, 10, { ranker: index }).candidates.map(
        (c) => c.documentId,
      ),
    ).toEqual(["late"]);

    repointChunkSource(db, ["late", "v1", "v2"], "archive");
    upsertChunks(db, [
      chunk({
        id: "late",
        documentId: "late",
        content: "zephyr budget",
        sourceId: "archive",
        sourceCreatedAt: "2026-03-27T08:00:00Z",
      }),
    ]);
    for (const filters of [
      { sourceIds: ["drive"] },
      { sourceIds: ["archive"] },
      { sourceIds: ["archive"], dateFrom: "2026-03-27" },
      { dateTo: "2026-03-03" },
    ]) {
      for (const query of ["zephyr", "budget"]) {
        expect(
          bm25Search(db, query, filters, 50, { ranker: index }).candidates.map((c) => c.chunkRowid),
        ).toEqual(bm25Search(db, query, filters, 50).candidates.map((c) => c.chunkRowid));
      }
    }
  });

  test("without filter columns it scores unfiltered and the join still filters", () => {
    seedVariedCorpus(600);
    const built = LexicalIndex.build(db);
    const index = new LexicalIndex({ ...built.data, attributes: undefined });
    for (const filters of FILTER_CASES.slice(0, 4)) {
      expect(
        bm25Search(db, "budget", filters, 50, { ranker: index }).candidates.map(
          (c) => c.chunkRowid,
        ),
      ).toEqual(bm25Search(db, "budget", filters, 50).candidates.map((c) => c.chunkRowid));
    }
  });

  test("an unfiltered query scores exactly as before", () => {
    seedVariedCorpus(500);
    const index = LexicalIndex.build(db);
    const withEmptyFilter = index.rank(db, "budget review", 100, { filter: {} });
    expect(withEmptyFilter).toEqual(index.rank(db, "budget review", 100));
  });
});
