// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The recency browse's id read: every plan (the newest-first walk and each
 * restrictor drive) must return exactly what the original grouped query
 * returned, the planner must pick the walk for broad restrictors and a drive
 * for small ones, and the walk must stay an index walk that stops early.
 */

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type Database from "better-sqlite3";
type Db = Database.Database;
import { CHUNK_RECENCY_INDEX, CHUNK_STATS_INDEX, createIndexDatabase } from "../indexer/db.js";
import { OPEN_LOOP_SOURCE_ID } from "../brain/open-loop-source/source-meta.js";
import {
  DRIVE_MAX_ROWS,
  browseByRecency,
  chooseBrowsePlan,
  latestDocuments,
  walkNewestFirst,
  type BrowsePlan,
} from "./browse.js";
import { buildMetadataFilter } from "./metadata.js";
import { withDocIdRestriction } from "./docid-filter.js";
import { visibleChunkClause } from "./visible-chunks.js";
import type { SearchFilters } from "./types.js";

let db: Db;
let dbPath: string;

beforeEach(() => {
  dbPath = join(tmpdir(), `omnesis-browse-plan-${randomUUID()}.db`);
  db = createIndexDatabase(dbPath);
});

afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
});

/**
 * The id query browse ran before it chose a plan: the parity oracle. Verbatim,
 * it leaves the order of documents sharing a timestamp to SQLite's plan
 * (ascending ids when an index produced the groups, descending when a temp
 * B-tree did); `tieOrder` pins it to ascending ids, the order every plan keeps.
 */
function legacyLatest(
  filters: SearchFilters,
  documentIds: readonly string[] | undefined,
  limit: number,
  tieOrder = "",
): { document_id: string; mx: string }[] {
  if (documentIds && documentIds.length === 0) return [];
  const { clause: filterClause, params: filterParams } = buildMetadataFilter(filters, "c");
  return withDocIdRestriction(db, "c.document_id", documentIds, ({ clause, params }) =>
    db
      .prepare<(string | number)[], { document_id: string; mx: string }>(
        `SELECT c.document_id AS document_id, MAX(c.source_created_at) AS mx
       FROM chunks c
       WHERE ${visibleChunkClause("c")}
         AND ${filterClause}${clause}
       GROUP BY c.document_id
       ORDER BY mx DESC${tieOrder}
       LIMIT ?`,
      )
      .all(...filterParams, ...params, limit),
  );
}

const PLANS: BrowsePlan[] = [
  { kind: "walk" },
  { kind: "drive", index: CHUNK_STATS_INDEX },
  { kind: "drive", index: "idx_chunks_type" },
  { kind: "drive", index: "idx_chunks_document" },
];

const SOURCES = [
  { id: "mail:a", type: "email" },
  { id: "chat:a", type: "conversation" },
  { id: "notes:a", type: "note" },
  { id: "rare:a", type: "rare-kind" },
  { id: OPEN_LOOP_SOURCE_ID, type: "open-loop" },
];

/**
 * Invented corpus with the shapes that decide recency order: several chunks per
 * document with differing dates, many exact-timestamp ties across documents
 * (day-aligned chats), an empty date, tags, and documents pending purge.
 */
function seed(docCount: number): string[] {
  let state = 7;
  const rand = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  const insert = db.prepare(
    `INSERT INTO chunks (id, document_id, chunk_index, content, source_id, document_type, title,
       source_url, source_created_at, author, tags, relevance_score, embedding)
     VALUES (?, ?, ?, '', ?, ?, ?, NULL, ?, NULL, ?, NULL, NULL)`,
  );
  const ids: string[] = [];
  db.transaction(() => {
    for (let n = 0; n < docCount; n++) {
      const source = SOURCES[n % 17 === 0 ? 3 : n % 23 === 0 ? 4 : Math.floor(rand() * 3)];
      const docId = `${source.id.split(":")[0]}-${(n * 7919) % 100_003}`;
      ids.push(docId);
      const day = Math.floor(rand() * 60);
      const base =
        source.type === "conversation" ? day * 86_400_000 : Math.floor(rand() * 60 * 86_400_000);
      const chunks = 1 + Math.floor(rand() * 4);
      const tags = rand() < 0.2 ? JSON.stringify(["Finance"]) : null;
      for (let c = 0; c < chunks; c++) {
        const offset = rand() < 0.3 && c > 0 ? Math.floor(rand() * 5) * 86_400_000 : 0;
        const created =
          n % 101 === 0 ? "" : new Date(Date.UTC(2026, 0, 1) + base + offset).toISOString();
        insert.run(`${docId}#${c}`, docId, c, source.id, source.type, docId, created, tags);
      }
      if (n % 31 === 0) {
        db.prepare(
          "INSERT INTO pending_document_index_purges (document_id, source_deleted, queued_at) VALUES (?, ?, 0)",
        ).run(docId, n % 62 === 0 ? 0 : 1);
      }
    }
  })();
  return ids;
}

function cases(ids: string[]): { name: string; filters: SearchFilters; docs?: string[] }[] {
  return [
    { name: "no filter", filters: {} },
    { name: "one source", filters: { sourceIds: ["mail:a"] } },
    { name: "two sources", filters: { sourceIds: ["mail:a", "chat:a"] } },
    { name: "rare source", filters: { sourceIds: ["rare:a"] } },
    { name: "hidden source named", filters: { sourceIds: [OPEN_LOOP_SOURCE_ID] } },
    { name: "absent source", filters: { sourceIds: ["nowhere:a"] } },
    { name: "type", filters: { documentTypes: ["conversation"] } },
    { name: "rare type", filters: { documentTypes: ["rare-kind"] } },
    { name: "hidden type named", filters: { documentTypes: ["open-loop"] } },
    { name: "date from", filters: { dateFrom: "2026-02-01" } },
    { name: "date to (bare date)", filters: { dateTo: "2026-01-20" } },
    { name: "date range", filters: { dateFrom: "2026-01-10", dateTo: "2026-01-25" } },
    { name: "tag", filters: { tags: ["finance"] } },
    {
      name: "source + type + tag",
      filters: { sourceIds: ["notes:a"], documentTypes: ["note"], tags: ["finance"] },
    },
    { name: "small doc set", filters: {}, docs: ids.filter((_, i) => i % 97 === 0) },
    {
      name: "doc set + source",
      filters: { sourceIds: ["chat:a"] },
      docs: ids.filter((_, i) => i % 3 === 0),
    },
    {
      name: "doc set over the inline limit",
      filters: {},
      docs: [
        ...ids.filter((_, i) => i % 2 === 0),
        ...Array.from({ length: 12_000 }, (_, i) => `absent-${i}`),
      ],
    },
    { name: "doc set of absent ids", filters: {}, docs: ["absent-1", "absent-2"] },
  ];
}

/**
 * Two answers that differ only in which documents sharing a timestamp come
 * first: the same timestamps in the same order, and the same documents at every
 * timestamp but the last, where the limit may cut a tie at a different place.
 */
function expectSameUpToTies(
  a: { document_id: string; mx: string }[],
  b: { document_id: string; mx: string }[],
  label: string,
): void {
  expect(
    b.map((r) => r.mx),
    label,
  ).toEqual(a.map((r) => r.mx));
  const last = a.at(-1)?.mx;
  const byStamp = (rows: typeof a) =>
    rows
      .filter((r) => r.mx !== last)
      .map((r) => `${r.mx} ${r.document_id}`)
      .sort();
  expect(byStamp(b), label).toEqual(byStamp(a));
}

describe("every browse plan returns the original query's answer", () => {
  test("empty index", () => {
    for (const plan of PLANS) {
      expect(latestDocuments(db, { sourceIds: ["mail:a"] }, undefined, 50, plan)).toEqual([]);
      expect(latestDocuments(db, {}, ["doc-1"], 50, plan)).toEqual([]);
    }
    expect(browseByRecency(db, { documentTypes: ["email"] }, undefined, 50)).toEqual([]);
  });

  for (const size of [12, 600, 4_000]) {
    test(`${size} documents, every filter shape, limits 1 to beyond the corpus`, () => {
      const ids = seed(size);
      for (const c of cases(ids)) {
        for (const limit of [1, 7, 50, size * 2]) {
          const expected = legacyLatest(c.filters, c.docs, limit, ", c.document_id ASC");
          expectSameUpToTies(expected, legacyLatest(c.filters, c.docs, limit), c.name);
          for (const plan of PLANS) {
            const got = latestDocuments(db, c.filters, c.docs, limit, plan);
            expect(
              got,
              `${c.name}, limit ${limit}, ${plan.kind} ${"index" in plan ? plan.index : ""}`,
            ).toEqual(expected);
          }
        }
      }
    });
  }
});

describe("chooseBrowsePlan", () => {
  function choose(filters: SearchFilters, docs?: string[]): BrowsePlan {
    return withDocIdRestriction(db, "c.document_id", docs, (r) => chooseBrowsePlan(db, filters, r));
  }

  /** `rows` one-chunk documents `<source>-<n>` of one source and type. */
  function fill(source: string, type: string, rows: number): void {
    const insert = db.prepare(
      `INSERT INTO chunks (id, document_id, chunk_index, content, source_id, document_type, title, source_created_at)
       VALUES (?, ?, 0, '', ?, ?, '', '2026-03-01T00:00:00.000Z')`,
    );
    db.transaction(() => {
      for (let i = 0; i < rows; i++) insert.run(`${source}-${i}`, `${source}-${i}`, source, type);
    })();
  }

  test("a source, type or document set at most DRIVE_MAX_ROWS drives through its own index", () => {
    fill("small:a", "rare-kind", DRIVE_MAX_ROWS);
    expect(choose({ sourceIds: ["small:a"] })).toEqual({ kind: "drive", index: CHUNK_STATS_INDEX });
    expect(choose({ documentTypes: ["rare-kind"] })).toEqual({
      kind: "drive",
      index: "idx_chunks_type",
    });
    expect(choose({}, ["small:a-1", "small:a-2"])).toEqual({
      kind: "drive",
      index: "idx_chunks_document",
    });
  });

  test("one past DRIVE_MAX_ROWS walks, alone or summed over several values", () => {
    fill("big:a", "email", DRIVE_MAX_ROWS + 1);
    fill("half:a", "note", DRIVE_MAX_ROWS / 2);
    fill("half:b", "chat", DRIVE_MAX_ROWS / 2 + 1);
    expect(choose({ sourceIds: ["big:a"] })).toEqual({ kind: "walk" });
    expect(choose({ documentTypes: ["email"] })).toEqual({ kind: "walk" });
    expect(choose({ sourceIds: ["half:a", "half:b"] })).toEqual({ kind: "walk" });
    expect(choose({ documentTypes: ["note", "chat"] })).toEqual({ kind: "walk" });
    const many = Array.from({ length: DRIVE_MAX_ROWS + 1 }, (_, i) => `big:a-${i}`);
    expect(choose({}, many)).toEqual({ kind: "walk" });
  });

  test("the smallest restrictor drives", () => {
    fill("big:a", "email", DRIVE_MAX_ROWS + 1);
    fill("mid:a", "note", 500);
    fill("tiny:a", "rare-kind", 3);
    expect(choose({ sourceIds: ["big:a"], documentTypes: ["rare-kind"] })).toEqual({
      kind: "drive",
      index: "idx_chunks_type",
    });
    expect(choose({ sourceIds: ["mid:a"], documentTypes: ["note"] }, ["mid:a-1"])).toEqual({
      kind: "drive",
      index: "idx_chunks_document",
    });
    expect(choose({ sourceIds: ["tiny:a"], documentTypes: ["note"] })).toEqual({
      kind: "drive",
      index: CHUNK_STATS_INDEX,
    });
  });

  test("a document set staged in a temp table is counted by the ids that exist", () => {
    fill("a:a", "email", 10);
    const staged = ["a:a-1", "a:a-2", ...Array.from({ length: 12_000 }, (_, i) => `absent-${i}`)];
    expect(choose({}, staged)).toEqual({ kind: "drive", index: "idx_chunks_document" });
  });

  test("dates and tags have no index to count, so alone they walk", () => {
    expect(choose({ dateFrom: "2026-01-01" })).toEqual({ kind: "walk" });
    expect(choose({ tags: ["finance"] })).toEqual({ kind: "walk" });
  });
});

describe("the walk", () => {
  /** EXPLAIN QUERY PLAN of the statement the walk actually prepares, inside its read. */
  function walkPlan(filters: SearchFilters, docs?: string[]): string[][] {
    const plans: string[][] = [];
    const prepare = db.prepare.bind(db);
    const spy = vi.spyOn(db, "prepare").mockImplementation(((sql: string) => {
      if (sql.includes(`INDEXED BY ${CHUNK_RECENCY_INDEX}`)) {
        const placeholders = (sql.match(/\?/g) ?? []).length;
        plans.push(
          prepare<unknown[], { detail: string }>(`EXPLAIN QUERY PLAN ${sql}`)
            .all(...Array<null>(placeholders).fill(null))
            .map((r) => r.detail),
        );
      }
      return prepare(sql);
    }) as typeof db.prepare);
    try {
      latestDocuments(db, filters, docs, 10, { kind: "walk" });
    } finally {
      spy.mockRestore();
    }
    return plans;
  }

  test("reads the recency index in its own order, never sorting the matches", () => {
    const ids = seed(50);
    const shapes: { filters: SearchFilters; docs?: string[]; covering: boolean }[] = [
      { filters: {}, covering: true },
      { filters: { sourceIds: ["mail:a", "chat:a"] }, covering: true },
      { filters: { documentTypes: ["email"], dateFrom: "2026-01-05" }, covering: true },
      { filters: { dateFrom: "2026-01-05", dateTo: "2026-02-01" }, covering: true },
      { filters: {}, docs: ids.slice(0, 20), covering: true },
      {
        filters: {},
        docs: [...ids, ...Array.from({ length: 12_000 }, (_, i) => `absent-${i}`)],
        covering: true,
      },
      // Tags live only in the chunk row, so the walk reads it, still in index order.
      { filters: { tags: ["finance"] }, covering: false },
    ];
    for (const shape of shapes) {
      const plans = walkPlan(shape.filters, shape.docs);
      const label =
        JSON.stringify(shape.filters) + (shape.docs ? ` +${shape.docs.length} ids` : "");
      expect(plans, label).toHaveLength(1);
      expect(plans[0][0], label).toMatch(
        new RegExp(
          `^(SCAN|SEARCH) c USING ${shape.covering ? "COVERING " : ""}INDEX ${CHUNK_RECENCY_INDEX}\\b`,
        ),
      );
      expect(
        plans[0].some((d) => d.includes("TEMP B-TREE")),
        label,
      ).toBe(false);
    }
  });

  test("the recency index carries every column the walk filters on except tags", () => {
    const sql = db
      .prepare<[string], { sql: string }>(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?",
      )
      .get(CHUNK_RECENCY_INDEX)?.sql;
    expect(sql).toMatch(/\(source_created_at, document_id, source_id, document_type\)$/);
  });

  test("stops reading once it has its documents and has passed the tie at the cut", () => {
    // A long newest-first stream: five documents share each timestamp, and
    // every document appears twice (an older second chunk further down).
    let pulled = 0;
    function* stream() {
      for (let i = 0; i < 1_000_000; i++) {
        pulled++;
        const minute = Math.floor(i / 5);
        yield {
          document_id: `d${String(i % 5).padStart(2, "0")}-${minute % 3 === 2 ? minute - 2 : minute}`,
          mx: new Date(Date.UTC(2026, 0, 1) - minute * 60_000).toISOString(),
        };
      }
    }
    const got = walkNewestFirst(stream(), 7);
    // Minute 0 gives five documents, minute 1 five more; the cut falls inside
    // minute 1, which is read to its end and broken by document id.
    expect(got.map((r) => r.document_id)).toEqual([
      "d00-0",
      "d01-0",
      "d02-0",
      "d03-0",
      "d04-0",
      "d00-1",
      "d01-1",
    ]);
    // Ten rows for the two minutes, one more to see minute 2 begin.
    expect(pulled).toBe(11);
  });

  test("a document reached again lower down keeps its newest timestamp", () => {
    const rows = [
      { document_id: "b", mx: "2026-03-01" },
      { document_id: "a", mx: "2026-02-01" },
      { document_id: "b", mx: "2026-01-01" },
      { document_id: "c", mx: "2026-01-01" },
    ];
    expect(walkNewestFirst(rows, 10)).toEqual([
      { document_id: "b", mx: "2026-03-01" },
      { document_id: "a", mx: "2026-02-01" },
      { document_id: "c", mx: "2026-01-01" },
    ]);
  });
});
