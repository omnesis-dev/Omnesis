// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Search under source filters: every candidate lane applies the filters to
 * the index's copy of each record's details, the copy can lag the corpus but
 * nothing it lets through is returned or counted unless the corpus agrees,
 * and a filtered search runs only on a search worker.
 *
 * All fixture data is invented.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import usearch from "usearch";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { filterReadableDocumentIds } from "../access/filter-decision.js";
import { filterFieldsFor } from "../access/filter-fields.js";
import { compileSourceFilter } from "../access/filter-sql.js";
import {
  LEDGER_PROFILE,
  hide,
  insertDocument,
  label,
  publishList,
  publishProfile,
} from "../access/filter-test-utils.js";
import {
  buildFilterCopyBatch,
  refreshFilterListCopy,
  writeFilterCopyBatch,
} from "../indexer/filter-copy.js";
import {
  EMBEDDING_DIM,
  createIndexDatabase,
  upsertChunks,
  setActiveIndexVersion,
} from "../indexer/db.js";
import { SearchWorkerPool } from "../workers/search-pool.js";
import relevanceFixture from "./scope-relevance-fixture.json" with { type: "json" };
import {
  withScopeSearchAuthorization,
  type ScopeSearchAuthorization,
} from "./scope-authorization.js";
import { LexicalIndex } from "./lexical-index.js";
import { bm25Search } from "./bm25.js";
import { browseByRecency } from "./browse.js";
import { boundedExactVectorCandidates } from "./vector-bounded-exact.js";
import { hnswSearchCandidates, type HnswSearchOptions } from "./vector-hnsw.js";
import { createRowJob, workOnRowJob, type RowReaders } from "./row-job.js";
import { temporalLaneCandidates } from "./temporal-lane.js";
import {
  DEFAULT_SEARCH_PARAMS,
  DEFAULT_VECTOR_CONFIG,
  resolveSearchSettings,
  resolveDiversityConfig,
  resolveSourcePriorsConfig,
  resolveVectorConfig,
} from "./search-config.js";
import { FilteredSearchUnavailableError, SearchPipeline } from "./pipeline.js";
import { runCandidateGen, type CandidateGenRequest } from "./candidate-gen.js";
import type { Db } from "../data/types.js";

const SOURCE = "ledger:northstar";
const WHOLE = "ledger:archive";
const vector = new Float32Array([1, 0, 0, 0]);
const policy = hide(SOURCE, [label("L-secret")]);

let dir: string;
let corpus: Db;
let index: Db;
let pools: SearchWorkerPool[] = [];

beforeEach(() => {
  pools = [];
  dir = mkdtempSync(join(tmpdir(), "omnesis-scope-search-"));
  corpus = createFreshTestDatabase(join(dir, "corpus.db"));
  corpus
    .prepare(
      "INSERT INTO devices (id, name, kind, paired_at) VALUES ('00000000-0000-4000-8000-0000000000c1', 'Invented collector', 'collector', 1)",
    )
    .run();
  for (const id of [SOURCE, WHOLE]) {
    corpus
      .prepare(
        "INSERT INTO sources (id, type, account_id, device_id, created_at, updated_at) VALUES (?, 'ledger', ?, '00000000-0000-4000-8000-0000000000c1', 1, 1)",
      )
      .run(id, id.split(":")[1]);
  }
  publishProfile(corpus, "ledger", 5, LEDGER_PROFILE);
  publishList(corpus, { sourceId: SOURCE, field: "extra.labelIds" }, [
    { id: "L-secret", label: "Secret" },
    { id: "L-public", label: "Public" },
  ]);
  index = createIndexDatabase(join(dir, "index.db"));
});

afterEach(async () => {
  await Promise.all(pools.map((pool) => pool.dispose()));
  index.close();
  corpus.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A record in the corpus with its labels, and its chunk in the index. */
function document(
  id: string,
  labels: string[] = ["L-public"],
  options: { sourceId?: string; embedding?: Float32Array; createdAt?: string } = {},
) {
  const sourceId = options.sourceId ?? SOURCE;
  insertDocument(corpus, {
    id,
    sourceId,
    version: 3,
    metadata: { documentType: "entry", extra: { labelIds: labels } },
  });
  upsertChunks(index, [
    {
      id: `chunk-${id}`,
      documentId: id,
      sourceId,
      documentType: "entry",
      chunkIndex: 0,
      content: `invented telescope observatory plan ${id}`,
      title: id,
      sourceCreatedAt: options.createdAt ?? "2026-04-03T12:00:00Z",
      embedding: options.embedding ?? vector,
    },
  ]);
}

function relabel(id: string, labels: string[]) {
  corpus
    .prepare("UPDATE documents SET metadata = ? WHERE id = ?")
    .run(JSON.stringify({ documentType: "entry", extra: { labelIds: labels } }), id);
}

/** Bring the index's copy in line with the corpus. */
function sync() {
  refreshFilterListCopy({ corpusDb: corpus, indexDb: index });
  const ids = corpus
    .prepare<[], { id: string }>("SELECT id FROM documents")
    .all()
    .map((row) => row.id);
  writeFilterCopyBatch(index, buildFilterCopyBatch(corpus, ids));
}

function authorization(): ScopeSearchAuthorization {
  return { filters: [compileSourceFilter(policy, filterFieldsFor(corpus, "ledger"))] };
}

function offered(auth = authorization()) {
  return withScopeSearchAuthorization(index, auth, () =>
    browseByRecency(index, {}, undefined, 50).map((item) => item.documentId),
  );
}

async function attachSearchPool(pipeline: SearchPipeline) {
  const pool = new SearchWorkerPool({
    indexDbPath: join(dir, "index.db"),
    configDir: dir,
    concurrency: 1,
    maxInflightBeforeFallback: 2,
    heartbeatIntervalMs: 1000,
    heartbeatWarnGapMs: 10000,
    workerUrl: new URL("../workers/search-worker.ts", import.meta.url),
    workerExecArgv: ["--import", new URL("../workers/register-tsx.mjs", import.meta.url).href],
  });
  pools.push(pool);
  await pool.start();
  pipeline.setSearchPool(pool);
  return pool;
}

function pipeline() {
  const value = new SearchPipeline({ indexDb: index });
  value.setGatewayDb(corpus);
  return value;
}

test("every candidate lane authorizes its ranked pool, including memory BM25 and widening ANN", () => {
  for (let i = 0; i < 12; i++) document(`hidden-${i}`, ["L-secret"]);
  document("allowed", ["L-public"], { embedding: new Float32Array([0.8, 0.2, 0, 0]) });
  sync();
  withScopeSearchAuthorization(index, authorization(), () => {
    const ranker = LexicalIndex.build(index);
    const rank = vi.spyOn(ranker, "rank");
    const lexical = bm25Search(index, "telescope", {}, 1, {
      ranker,
    });
    expect(lexical.candidates.map((item) => item.documentId)).toEqual(["allowed"]);
    expect(lexical.ranker).toBe("memory");
    expect(rank).toHaveBeenCalled();
    expect(browseByRecency(index, {}, undefined, 1).map((item) => item.documentId)).toEqual([
      "allowed",
    ]);
    expect(
      boundedExactVectorCandidates(index, vector, {}, 1, 50)?.map((item) => item.documentId),
    ).toEqual(["allowed"]);
    const rowids = index
      .prepare<[], { rowid: number }>("SELECT rowid FROM chunks ORDER BY rowid")
      .all();
    const search = vi.fn((_query: Float32Array, k: number) =>
      rowids.slice(0, k).map(({ rowid }) => ({ key: BigInt(rowid), distance: 0 })),
    );
    expect(
      hnswSearchCandidates({ search, maybeRefresh() {}, size: () => 13 }, index, vector, {}, 1).map(
        (item) => item.documentId,
      ),
    ).toEqual(["allowed"]);
    expect(search.mock.calls.map(([, k]) => k)).toEqual([10, 13]);
    const temporal = temporalLaneCandidates(
      index,
      undefined,
      {
        windows: [{ start: "2026-04-01", endExclusive: "2026-04-10" }],
        eventDocumentIds: [],
        text: "telescope",
        vector,
        weight: 1,
      },
      {},
      undefined,
      1,
      { commonTokenThreshold: 0 },
    );
    expect(temporal.candidates.map((item) => item.documentId)).toEqual(["allowed"]);
  });
});

test("a record the copy does not hold, or holds under an older declaration, is offered by no lane", () => {
  document("copied");
  sync();
  document("not-copied");
  expect(offered()).toEqual(["copied"]);
  // A new declaration of the source: every row written under the old one is unknown.
  publishProfile(corpus, "ledger", 6, {
    ...LEDGER_PROFILE,
    metadataFields: LEDGER_PROFILE.metadataFields!.slice(0, 1),
  } as typeof LEDGER_PROFILE);
  expect(offered()).toEqual([]);
  sync();
  expect(offered().sort()).toEqual(["copied", "not-copied"]);
});

test("a hidden label added after the copy was written is never returned or counted, and the copy needs no reembedding", async () => {
  document("turned-secret", ["L-public"], { createdAt: "2026-04-05T12:00:00Z" });
  document("still-public");
  document("whole", ["L-public"], { sourceId: WHOLE });
  sync();
  const search = pipeline();
  await attachSearchPool(search);
  const ask = () =>
    search.search(
      { text: "telescope", limit: 10 },
      { sourceIds: [SOURCE, WHOLE], scopePolicies: [policy] },
    );
  expect((await ask()).results.map((row) => row.documentId).sort()).toEqual([
    "still-public",
    "turned-secret",
    "whole",
  ]);
  const embedding = index
    .prepare("SELECT embedding FROM chunks WHERE document_id = ?")
    .get("turned-secret");

  relabel("turned-secret", ["L-public", "L-secret"]);
  // The copy still says "public": candidate generation offers the record.
  expect(offered()).toContain("turned-secret");
  const stale = await ask();
  expect(stale.results.map((row) => row.documentId).sort()).toEqual(["still-public", "whole"]);
  expect(stale.facets).toEqual({
    byType: { entry: 2 },
    bySource: { [SOURCE]: 1, [WHOLE]: 1 },
  });

  sync();
  expect(offered()).not.toContain("turned-secret");
  expect((await ask()).results.map((row) => row.documentId).sort()).toEqual([
    "still-public",
    "whole",
  ]);
  expect(
    index.prepare("SELECT embedding FROM chunks WHERE document_id = ?").get("turned-secret"),
  ).toEqual(embedding);
});

test("a filter on one account keeps the other accounts whole, and an empty source list reads nothing", async () => {
  document("filtered");
  document("hidden", ["L-secret"]);
  document("whole", ["L-secret"], { sourceId: WHOLE });
  sync();
  const search = pipeline();
  await attachSearchPool(search);
  const result = await search.search({ text: "telescope", limit: 5 }, { scopePolicies: [policy] });
  expect(result.results.map((row) => row.documentId).sort()).toEqual(["filtered", "whole"]);
  const none = await search.search(
    { text: "telescope", limit: 5 },
    { sourceIds: [], scopePolicies: [policy] },
  );
  expect(none.results).toEqual([]);
});

test("a real search worker applies compiled filters to both the lexical and the browse pool", async () => {
  document("hidden", ["L-secret"]);
  document("allowed");
  sync();
  const pool = new SearchWorkerPool({
    indexDbPath: join(dir, "index.db"),
    configDir: dir,
    concurrency: 1,
    maxInflightBeforeFallback: 2,
    heartbeatIntervalMs: 1000,
    heartbeatWarnGapMs: 10000,
    workerUrl: new URL("../workers/search-worker.ts", import.meta.url),
    workerExecArgv: ["--import", new URL("../workers/register-tsx.mjs", import.meta.url).href],
  });
  pools.push(pool);
  await pool.start();
  const settings = resolveSearchSettings(undefined);
  const request: CandidateGenRequest = {
    mode: "hybrid",
    bm25Text: "telescope",
    embedderPresent: false,
    queryVector: null,
    queryModelId: null,
    embedMs: 0,
    filters: {},
    allowedDocumentIds: undefined,
    candidateLimit: 5,
    limit: 5,
    settings,
    vectorConfig: resolveVectorConfig(undefined),
    sourcePriors: resolveSourcePriorsConfig(
      undefined,
      {},
      { docCounts: [], rrfK: settings.params.rrfK },
    ),
    diversity: resolveDiversityConfig(undefined),
    commonTokenThreshold: 0,
    scopeAuthorization: authorization(),
  };
  expect((await pool.candidateGen(request)).results.map((row) => row.documentId)).toEqual([
    "allowed",
  ]);
  expect(
    (await pool.candidateGen({ ...request, mode: "browse", bm25Text: "" })).results.map(
      (row) => row.documentId,
    ),
  ).toEqual(["allowed"]);
  // The filter travels as compiled SQL, never as a list of readable ids.
  expect(request.allowedDocumentIds).toBeUndefined();
});

test("a filtered search with no search worker fails, while an unfiltered one runs inline", async () => {
  document("one");
  sync();
  const search = pipeline();
  const filtered = search.search({ text: "telescope", limit: 5 }, { scopePolicies: [policy] });
  await expect(filtered).rejects.toBeInstanceOf(FilteredSearchUnavailableError);
  await expect(filtered).rejects.toThrow("gateway.searchWorker.concurrency");
  expect(
    (await search.search({ text: "telescope", limit: 5 })).results.map((row) => row.documentId),
  ).toEqual(["one"]);
});

test("filtered exact vectors keep the embedding generation guard during same-dimension model swaps", () => {
  document("one");
  sync();
  index
    .prepare(
      "INSERT INTO index_versions(version,state,embed_model,embed_dim,created_at) VALUES(1,'active','new-model',4,'2026-01-01')",
    )
    .run();
  setActiveIndexVersion(index, 1);
  withScopeSearchAuthorization(index, authorization(), () => {
    expect(() =>
      boundedExactVectorCandidates(index, vector, {}, 1, 500, undefined, "old-model"),
    ).toThrow("different embedding generation");
    expect(
      boundedExactVectorCandidates(index, vector, {}, 1, 500, undefined, "new-model")?.map(
        (row) => row.documentId,
      ),
    ).toEqual(["one"]);
  });
});

test("large scoped sets use ANN instead of reading every permitted embedding", () => {
  for (let i = 0; i < 20; i++) document(`entry-${i}`);
  document("hidden-neighbour", ["L-secret"]);
  sync();
  withScopeSearchAuthorization(index, authorization(), () => {
    expect(index.inTransaction).toBe(false);
    expect(boundedExactVectorCandidates(index, vector, {}, 2, 5)).toBeNull();
    const rowids = index
      .prepare<[], { rowid: number }>("SELECT rowid FROM chunks ORDER BY rowid DESC")
      .all();
    const search = vi.fn((_query: Float32Array, k: number) =>
      rowids.slice(0, k).map(({ rowid }) => ({ key: BigInt(rowid), distance: 0 })),
    );
    const hits = hnswSearchCandidates(
      { search, maybeRefresh() {}, size: () => 21 },
      index,
      vector,
      {},
      2,
    );
    expect(search).toHaveBeenCalled();
    expect(hits).toHaveLength(2);
    expect(hits.every((hit) => hit.documentId !== "hidden-neighbour")).toBe(true);
  });
});

test("a filtered search ranks the same with its rows scored by other threads, which decide nothing", () => {
  for (let i = 0; i < 60; i++) {
    const angle = (i * 7) % 60;
    document(`entry-${i}`, [i < 8 || i % 3 === 0 ? "L-secret" : "L-public"], {
      embedding: new Float32Array([Math.cos(angle / 60), Math.sin(angle / 60), 0, 0]),
    });
  }
  sync();
  const hits = index
    .prepare<[], number>("SELECT rowid FROM chunks ORDER BY rowid")
    .pluck()
    .all()
    .map((rowid) => ({ key: BigInt(rowid), distance: 0 }));
  const graph = {
    search: (_: Float32Array, k: number) => hits.slice(0, k),
    maybeRefresh() {},
    size: () => hits.length,
  };
  const scored: number[] = [];
  const readers: RowReaders = {
    helpers: 1,
    score(db, query, rowids, filter) {
      scored.push(...rowids);
      const job = createRowJob("score", rowids, query, filter);
      workOnRowJob(db, job);
      return job.scores;
    },
    warm() {},
  };
  const search = (options: HnswSearchOptions) =>
    withScopeSearchAuthorization(index, authorization(), () =>
      hnswSearchCandidates(graph, index, vector, {}, 5, { hnswOverFetch: 2, ...options }),
    );
  const alone = search({});
  expect(alone).toHaveLength(5);
  const hidden = (id: string) => Number(id.split("-")[1]) < 8 || Number(id.split("-")[1]) % 3 === 0;
  expect(alone.filter((item) => hidden(item.documentId))).toEqual([]);
  expect(search({ readers })).toEqual(alone);
  expect(scored.length).toBeGreaterThan(10);
  // Widening the graph's head scores only the rows the narrower head did not have.
  expect(new Set(scored).size).toBe(scored.length);
});

test("filtered native batches check cancellation and release authorization after failure", () => {
  document("allowed");
  sync();
  const stopped = new Error("request deadline");
  expect(() =>
    withScopeSearchAuthorization(
      index,
      authorization(),
      () => boundedExactVectorCandidates(index, vector, {}, 5, 50),
      () => {
        throw stopped;
      },
    ),
  ).toThrow(stopped);
  expect(index.inTransaction).toBe(false);
  expect(offered()).toEqual(["allowed"]);
});

test("an ungranted source is refused without a search worker or candidate work", async () => {
  document("allowed");
  sync();
  const result = await pipeline().search(
    { text: "telescope", filters: { sourceIds: [WHOLE] } },
    { sourceIds: [SOURCE], scopePolicies: [policy] },
  );
  expect(result.results).toEqual([]);
  expect(result.stages).toBeUndefined();
});

test("a permission change after allowlist resolution is checked again before lexical hits are offered", () => {
  document("became-hidden");
  document("allowed");
  sync();
  const ranker = LexicalIndex.build(index);
  const original = ranker.rank.bind(ranker);
  vi.spyOn(ranker, "rank").mockImplementation((...args) => {
    relabel("became-hidden", ["L-secret"]);
    sync();
    return original(...args);
  });
  withScopeSearchAuthorization(index, authorization(), () => {
    expect(
      bm25Search(index, "telescope", {}, 10, { ranker }).candidates.map((hit) => hit.documentId),
    ).toEqual(["allowed"]);
  });
});

test("a generation flip during filtered ANN widening is refused before embedding bytes are read", () => {
  document("allowed");
  sync();
  index
    .prepare(
      "INSERT INTO index_versions(version,state,embed_model,embed_dim,created_at) VALUES(1,'active','old-model',4,'2026-01-01')",
    )
    .run();
  setActiveIndexVersion(index, 1);
  const rowid = index.prepare<[], { rowid: number }>("SELECT rowid FROM chunks").get()!.rowid;
  const search = vi.fn(() => {
    index.prepare("UPDATE index_versions SET embed_model='new-model' WHERE version=1").run();
    return [{ key: BigInt(rowid), distance: 0 }];
  });
  withScopeSearchAuthorization(index, authorization(), () => {
    expect(() =>
      hnswSearchCandidates({ search, maybeRefresh() {}, size: () => 1 }, index, vector, {}, 1, {
        expectedModelId: "old-model",
      }),
    ).toThrow("different embedding generation");
  });
  expect(index.inTransaction).toBe(false);
});

test("a permission-resolution cancellation is not swallowed into an expensive FTS fallback", () => {
  document("allowed");
  sync();
  const ranker = LexicalIndex.build(index);
  const reason = new Error("permission deadline");
  expect(() =>
    withScopeSearchAuthorization(
      index,
      authorization(),
      () => bm25Search(index, "telescope", {}, 10, { ranker }),
      () => {
        throw reason;
      },
    ),
  ).toThrow(reason);
});

test("memory ranking authorizes only query-matched chunks inside the requested source", () => {
  document("allowed");
  for (let i = 0; i < 30; i++) document(`other-source-${i}`, ["L-public"], { sourceId: WHOLE });
  sync();
  const ranker = LexicalIndex.build(index);
  const original = ranker.rank.bind(ranker);
  const inputs: number[][] = [];
  vi.spyOn(ranker, "rank").mockImplementation((db, query, k, opts) => {
    const authorize = opts?.filter?.authorizeRowids;
    return original(db, query, k, {
      ...opts,
      filter: {
        ...opts?.filter,
        authorizeRowids: authorize
          ? (rowids) => {
              inputs.push([...rowids]);
              return authorize(rowids);
            }
          : undefined,
      },
    });
  });
  withScopeSearchAuthorization(index, authorization(), () => {
    expect(
      bm25Search(index, "telescope", { sourceIds: [SOURCE] }, 10, { ranker }).candidates.map(
        (hit) => hit.documentId,
      ),
    ).toEqual(["allowed"]);
  });
  expect(inputs).toHaveLength(1);
  expect(inputs[0]).toHaveLength(1);
});

test("a filtered time window with unmatched text returns no unrelated recency fallback", () => {
  document("allowed");
  sync();
  withScopeSearchAuthorization(index, authorization(), () => {
    const lane = {
      windows: [{ start: "2026-04-01", endExclusive: "2026-04-10" }],
      eventDocumentIds: [],
      text: "kumquat",
      vector: null,
      weight: 1,
    };
    expect(
      temporalLaneCandidates(index, undefined, lane, {}, undefined, 10, { commonTokenThreshold: 0 })
        .candidates,
    ).toEqual([]);
    expect(
      temporalLaneCandidates(index, undefined, { ...lane, text: "" }, {}, undefined, 10, {
        commonTokenThreshold: 0,
      }).candidates.map((hit) => hit.documentId),
    ).toEqual(["allowed"]);
  });
});

function candidateRequest(queryVector: Float32Array, bm25Text: string): CandidateGenRequest {
  const settings = resolveSearchSettings(undefined);
  return {
    mode: "hybrid",
    bm25Text,
    embedderPresent: true,
    queryVector,
    queryModelId: null,
    embedMs: 0,
    filters: {},
    allowedDocumentIds: undefined,
    candidateLimit: 5,
    limit: 5,
    settings,
    vectorConfig: resolveVectorConfig(undefined),
    sourcePriors: resolveSourcePriorsConfig(
      undefined,
      {},
      { docCounts: [], rrfK: settings.params.rrfK },
    ),
    diversity: resolveDiversityConfig(undefined),
    commonTokenThreshold: 0,
    scopeAuthorization: authorization(),
  };
}

test("scoped semantic search rejects unrelated real-model vectors while retaining relevant and lexical matches", () => {
  document("forecast", ["L-public"], {
    embedding: Float32Array.from(relevanceFixture.passageVector),
  });
  index
    .prepare("UPDATE chunks SET content=? WHERE document_id=?")
    .run(relevanceFixture.passage, "forecast");
  sync();
  const resources = {
    indexDb: index,
    usearchRead: {
      maybeRefresh() {},
      size: () => 1,
      search: () => {
        throw new Error("Small scope must use exact vectors");
      },
    },
  };
  const relevant = candidateRequest(
    Float32Array.from(relevanceFixture.goldQueryVector),
    "precipitation protection",
  );
  const unrelated = candidateRequest(
    Float32Array.from(relevanceFixture.unrelatedQueryVector),
    "itinerary conference",
  );
  expect(runCandidateGen(resources, relevant).results.map((hit) => hit.documentId)).toEqual([
    "forecast",
  ]);
  expect(runCandidateGen(resources, unrelated).results).toEqual([]);
  expect(
    runCandidateGen(resources, {
      ...unrelated,
      vectorConfig: { ...unrelated.vectorConfig, filteredMinSimilarity: 0 },
    }).results.map((hit) => hit.documentId),
  ).toEqual(["forecast"]);
  expect(
    runCandidateGen(resources, { ...unrelated, bm25Text: "parasol" }).results.map(
      (hit) => hit.documentId,
    ),
  ).toEqual(["forecast"]);
  // Ordinary search keeps its existing model-independent nearest-neighbour behavior.
  expect(
    runCandidateGen(resources, { ...unrelated, scopeAuthorization: undefined }).results.map(
      (hit) => hit.documentId,
    ),
  ).toEqual(["forecast"]);
});

test("a corpus-proven tiny permitted set exact-ranks a long document without scanning the global graph", () => {
  for (let i = 0; i < 600; i++) document(`hidden-${i}`, ["L-secret"]);
  document("allowed");
  upsertChunks(
    index,
    Array.from({ length: 600 }, (_, i) => ({
      id: `long-${i}`,
      documentId: "allowed",
      sourceId: SOURCE,
      documentType: "entry",
      chunkIndex: i + 1,
      content: "observatory",
      title: "allowed",
      sourceCreatedAt: "2026-04-03T12:00:00Z",
      embedding: vector,
    })),
  );
  sync();
  let checkpoints = 0;
  withScopeSearchAuthorization(
    index,
    { ...authorization(), smallDocumentSet: true },
    () => {
      const results = boundedExactVectorCandidates(index, vector, {}, 5, 5, ["allowed"]);
      expect(results).toHaveLength(5);
      expect(results!.every((hit) => hit.documentId === "allowed")).toBe(true);
    },
    () => {
      expect(index.inTransaction).toBe(false);
      checkpoints++;
    },
  );
  expect(checkpoints).toBeGreaterThan(3);
});

test("broad filtered ANN calls stop widening before a full-graph call and exact fallback preserves rare readable records", () => {
  for (let i = 0; i < 40; i++) document(`hidden-${i}`, ["L-secret"]);
  document("rare");
  sync();
  const rowids = index
    .prepare<[], { rowid: number }>("SELECT rowid FROM chunks ORDER BY rowid")
    .all();
  const search = vi.fn((_query: Float32Array, k: number) =>
    rowids.slice(0, k).map(({ rowid }) => ({ key: BigInt(rowid), distance: 0 })),
  );
  withScopeSearchAuthorization(index, authorization(), () => {
    expect(
      hnswSearchCandidates(
        { search, maybeRefresh() {}, size: () => 1000000 },
        index,
        vector,
        {},
        5,
        { filteredAnnMaxCandidates: 16 },
      ).map((hit) => hit.documentId),
    ).toEqual(["rare"]);
  });
  expect(Math.max(...search.mock.calls.map(([, k]) => k))).toBe(16);
});

test("the pipeline passes a bounded corpus allowlist to its real search worker", async () => {
  document("allowed");
  document("hidden", ["L-secret"]);
  sync();
  const search = pipeline();
  const small = vi.fn(async () => ["allowed"]);
  search.setFilterRecheckReads({
    smallAllowedDocumentIds: small,
    filterReadableDocumentIds: async (grant, ids) => [
      ...filterReadableDocumentIds(corpus, grant, ids),
    ],
  });
  const pool = await attachSearchPool(search);
  const dispatched = vi.spyOn(pool, "candidateGen");
  expect(
    (
      await search.search(
        { text: "telescope", limit: 5 },
        { sourceIds: [SOURCE], scopePolicies: [policy] },
      )
    ).results.map((hit) => hit.documentId),
  ).toEqual(["allowed"]);
  expect(small).toHaveBeenCalledOnce();
  expect(dispatched.mock.calls[0]![0].allowedDocumentIds).toEqual(["allowed"]);
  expect(dispatched.mock.calls[0]![0].scopeAuthorization?.smallDocumentSet).toBe(true);
});

test("a filtered worker deadline names the exceeded budget without falling back inline", async () => {
  document("allowed");
  sync();
  const search = pipeline();
  const pool = await attachSearchPool(search);
  vi.spyOn(pool, "candidateGen").mockRejectedValueOnce(new DOMException("expired", "TimeoutError"));
  await expect(
    search.search({ text: "telescope" }, { sourceIds: [SOURCE], scopePolicies: [policy] }),
  ).rejects.toMatchObject({
    name: "TimeoutError",
    message: expect.stringContaining("Try a narrower source or query"),
  });
});

test("temporal vectors keep the validated main-vector model when the query model id is unspecified", () => {
  document("allowed");
  sync();
  index
    .prepare(
      "INSERT INTO index_versions(version,state,embed_model,embed_dim,created_at) VALUES(1,'active','old-model',4,'2026-01-01')",
    )
    .run();
  setActiveIndexVersion(index, 1);
  const lane = {
    windows: [{ start: "2026-04-01", endExclusive: "2026-04-10" }],
    eventDocumentIds: [],
    text: "telescope",
    vector,
    weight: 1,
  };
  const request: CandidateGenRequest = {
    ...candidateRequest(vector, "telescope"),
    get temporal() {
      // Model publication races precisely with entry into the temporal lane.
      index.prepare("UPDATE index_versions SET embed_model='new-model' WHERE version=1").run();
      return lane;
    },
  };
  expect(() =>
    runCandidateGen(
      {
        indexDb: index,
        usearchRead: {
          maybeRefresh() {},
          activeModelId: () => "old-model",
          size: () => 1,
          search: () => [],
        },
      },
      request,
    ),
  ).toThrow("different embedding generation");
});

test("the complete streaming fallback stops between all-hidden pages without a held read transaction", () => {
  for (let i = 0; i < 600; i++) document(`hidden-${i}`, ["L-secret"]);
  document("allowed");
  sync();
  const search = vi.fn(() => []);
  const reason = new Error("stream deadline");
  let checks = 0;
  expect(() =>
    withScopeSearchAuthorization(
      index,
      authorization(),
      () =>
        hnswSearchCandidates(
          { search, maybeRefresh() {}, size: () => 1000000 },
          index,
          vector,
          {},
          5,
          { filteredAnnMaxCandidates: 8 },
        ),
      () => {
        expect(index.inTransaction).toBe(false);
        if (++checks === 3) throw reason;
      },
    ),
  ).toThrow(reason);
  expect(search).toHaveBeenCalledOnce();
});

test("high-dimensional exact batches retain the vector byte budget for a small long-document scope", () => {
  const embedding = new Float32Array(EMBEDDING_DIM * 8);
  embedding[0] = 1;
  document("allowed", ["L-public"], { embedding });
  upsertChunks(
    index,
    Array.from({ length: 100 }, (_, i) => ({
      id: `wide-${i}`,
      documentId: "allowed",
      sourceId: SOURCE,
      documentType: "entry",
      chunkIndex: i + 1,
      content: "observatory",
      title: "allowed",
      sourceCreatedAt: "2026-04-03T12:00:00Z",
      embedding,
    })),
  );
  sync();
  const exact = vi.spyOn(usearch, "exactSearch");
  try {
    withScopeSearchAuthorization(index, { ...authorization(), smallDocumentSet: true }, () => {
      expect(boundedExactVectorCandidates(index, embedding, {}, 3, 5, ["allowed"])).toHaveLength(3);
    });
    expect(exact.mock.calls.length).toBeGreaterThan(1);
    const budget =
      DEFAULT_SEARCH_PARAMS.candidateLimit *
      DEFAULT_VECTOR_CONFIG.hnswOverFetch *
      EMBEDDING_DIM *
      Float32Array.BYTES_PER_ELEMENT;
    expect(
      exact.mock.calls.every(
        ([matrix]) => matrix instanceof Float32Array && matrix.byteLength <= budget,
      ),
    ).toBe(true);
  } finally {
    exact.mockRestore();
  }
});

/** Keep two scoring pages in scope and more than the 500-row budget overall.
 * Only the scan test needs thousands of unrelated rows in the WAL. */
function rawSmallSource(unrelatedChunks = 256) {
  document("raw-hidden", ["L-secret"]);
  document("raw-allowed-a");
  document("raw-allowed-b");
  upsertChunks(
    index,
    Array.from({ length: 258 + unrelatedChunks }, (_, i) => ({
      id: `raw-scope-${i}`,
      documentId: i < 258 ? "raw-allowed-a" : `unrelated-${i}`,
      sourceId: i < 258 ? SOURCE : WHOLE,
      documentType: "entry",
      chunkIndex: i + 1,
      content: "invented observatory",
      title: "Invented scope fixture",
      sourceCreatedAt: "2026-04-03T12:00:00Z",
      embedding: vector,
    })),
  );
  sync();
}

test("raw small sources score only their bounded header IDs without a query-wide snapshot or corpus scan", () => {
  rawSmallSource(4096);
  const prepare = index.prepare.bind(index);
  let globalHeadersRead = 0;
  const scoringPages: number[] = [];
  const spy = vi.spyOn(index, "prepare").mockImplementation(((sql: string) => {
    const statement = prepare(sql);
    if (sql === "SELECT rowid FROM chunks WHERE rowid > ? ORDER BY rowid LIMIT ?") {
      const all = statement.all.bind(statement);
      vi.spyOn(statement, "all").mockImplementation((...params: unknown[]) => {
        const rows = all(...params);
        globalHeadersRead += rows.length;
        return rows;
      });
    }
    if (sql.includes("c.embedding") && sql.includes("CROSS JOIN chunks")) {
      const all = statement.all.bind(statement);
      vi.spyOn(statement, "all").mockImplementation((...params: unknown[]) => {
        scoringPages.push((JSON.parse(String(params[0])) as number[]).length);
        return all(...params);
      });
    }
    return statement;
  }) as typeof index.prepare);
  let checkpoints = 0;
  try {
    const result = withScopeSearchAuthorization(
      index,
      authorization(), // No materialized smallDocumentSet and no documentIds.
      () => boundedExactVectorCandidates(index, vector, { sourceIds: [SOURCE] }, 5, 500),
      () => {
        expect(index.inTransaction).toBe(false);
        checkpoints++;
      },
    );
    expect(result?.map((hit) => hit.chunkRowid)).toEqual([2, 3, 4, 5, 6]);
    expect(result?.every((hit) => hit.documentId.startsWith("raw-allowed"))).toBe(true);
    expect(globalHeadersRead).toBe(0);
    expect(scoringPages).toEqual([256, 5]);
    expect(checkpoints).toBeGreaterThanOrEqual(scoringPages.length);
    expect(index.inTransaction).toBe(false);
  } finally {
    spy.mockRestore();
  }
});

test("raw bounded vector scopes cancel between scoring pages after releasing the read snapshot", () => {
  rawSmallSource();
  const reason = new Error("bounded scope deadline");
  const exact = vi.spyOn(usearch, "exactSearch");
  try {
    expect(() =>
      withScopeSearchAuthorization(
        index,
        authorization(),
        () => boundedExactVectorCandidates(index, vector, { sourceIds: [SOURCE] }, 5, 500),
        () => {
          expect(index.inTransaction).toBe(false);
          if (exact.mock.calls.length === 1) throw reason;
        },
      ),
    ).toThrow(reason);
    expect(exact).toHaveBeenCalledOnce();
    expect(index.inTransaction).toBe(false);
  } finally {
    exact.mockRestore();
  }
});

test.each(["model", "dimension", "version"] as const)(
  "raw bounded vector scopes check the %s guard on every scoring page",
  (change) => {
    rawSmallSource();
    index
      .prepare(
        "INSERT INTO index_versions(version,state,embed_model,embed_dim,created_at) VALUES(1,'active','old-model',4,'2026-01-01'),(2,'ready','old-model',4,'2026-01-01')",
      )
      .run();
    setActiveIndexVersion(index, 1);
    const exact = vi.spyOn(usearch, "exactSearch");
    try {
      expect(() =>
        withScopeSearchAuthorization(
          index,
          authorization(),
          () =>
            boundedExactVectorCandidates(
              index,
              vector,
              { sourceIds: [SOURCE] },
              5,
              500,
              undefined,
              "old-model",
            ),
          () => {
            expect(index.inTransaction).toBe(false);
            if (exact.mock.calls.length !== 1) return;
            if (change === "version") setActiveIndexVersion(index, 2);
            else
              index
                .prepare(
                  change === "model"
                    ? "UPDATE index_versions SET embed_model='new-model' WHERE version=1"
                    : "UPDATE index_versions SET embed_dim=8 WHERE version=1",
                )
                .run();
          },
        ),
      ).toThrow("different embedding generation");
      expect(exact).toHaveBeenCalledOnce();
      expect(index.inTransaction).toBe(false);
    } finally {
      exact.mockRestore();
    }
  },
);
