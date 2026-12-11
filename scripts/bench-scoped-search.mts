// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Synthetic scoped-search microbenchmark; no gateway or model requests. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import usearch from "usearch";
import { createDatabase } from "../packages/gateway/src/db.js";
import { createIndexDatabase, upsertChunks } from "../packages/gateway/src/indexer/db.js";
import {
  buildFilterCopyBatch,
  refreshFilterListCopy,
  writeFilterCopyBatch,
} from "../packages/gateway/src/indexer/filter-copy.js";
import {
  LEDGER_PROFILE,
  hide,
  insertDocument,
  label,
  publishList,
  publishProfile,
  shareOnly,
  startFilterIndexing,
} from "../packages/gateway/src/access/filter-test-utils.js";
import { settleFilterValues } from "../packages/gateway/src/access/filter-values.js";
import { smallAllowedDocumentIds } from "../packages/gateway/src/access/small-allowed-documents.js";
import { filterReadableDocumentIds } from "../packages/gateway/src/access/filter-decision.js";
import { filterFieldsFor } from "../packages/gateway/src/access/filter-fields.js";
import { compileSourceFilter } from "../packages/gateway/src/access/filter-sql.js";
import { withScopeSearchAuthorization } from "../packages/gateway/src/search/scope-authorization.js";
import { scopedVectorCandidates } from "../packages/gateway/src/search/scoped-vector.js";
import { boundedExactVectorCandidates } from "../packages/gateway/src/search/vector-bounded-exact.js";
import { hnswSearchCandidates } from "../packages/gateway/src/search/vector-hnsw.js";
import { LexicalIndex } from "../packages/gateway/src/search/lexical-index.js";
import { bm25Search } from "../packages/gateway/src/search/bm25.js";
import type { Db } from "../packages/gateway/src/data/types.js";

const legacy = process.argv.includes("--legacy");
const baselineFlag = process.argv.indexOf("--baseline-checkout");
const baselineRoot = baselineFlag < 0 ? undefined : process.argv[baselineFlag + 1];
const loadBaseline = (name: string) =>
  import(pathToFileURL(resolve(baselineRoot!, `packages/gateway/src/search/${name}.ts`)).href);
const baseline = baselineRoot
  ? {
      lexical: await loadBaseline("bm25"),
      vector: await loadBaseline("scoped-vector"),
      scope: await loadBaseline("scope-authorization"),
    }
  : null;
const tinySource = process.argv.includes("--tiny-source");
const global = process.argv.includes("--global");
const count = Number(process.env.OMNESIS_SCOPED_BENCH_ROWS ?? 10_000);
const dimensions = 384;
const filters = global ? {} : { sourceIds: ["ledger:northstar"] };
const source = "ledger:northstar";
const dir = mkdtempSync(join(tmpdir(), "omnesis-filter-bench-"));
const corpus = createDatabase(join(dir, "corpus.db")) as unknown as Db;
const index = createIndexDatabase(join(dir, "index.db"));
const graph = new usearch.Index({
  dimensions,
  metric: usearch.MetricKind.Hamming,
  quantization: usearch.ScalarKind.B1,
  connectivity: 16,
  expansion_add: 128,
  expansion_search: 64,
});
try {
  corpus
    .prepare(
      "INSERT INTO devices (id,name,kind,paired_at) VALUES ('00000000-0000-4000-8000-0000000000c1','Invented collector','collector',1)",
    )
    .run();
  corpus
    .prepare(
      "INSERT INTO sources (id,type,account_id,device_id,created_at,updated_at) VALUES (?, 'ledger','northstar','00000000-0000-4000-8000-0000000000c1',1,1)",
    )
    .run(source);
  if (tinySource)
    corpus
      .prepare(
        "INSERT INTO sources (id,type,account_id,device_id,created_at,updated_at) VALUES (?, 'ledger','archive','00000000-0000-4000-8000-0000000000c1',1,1)",
      )
      .run("ledger:archive");
  const sourceOf = (i: number) => (tinySource && i >= 13 ? "ledger:archive" : source);
  startFilterIndexing(corpus);
  publishProfile(corpus, "ledger", 5, LEDGER_PROFILE);
  for (const sourceId of tinySource ? [source, "ledger:archive"] : [source])
    publishList(corpus, { sourceId, field: "extra.labelIds" }, [
      { id: "L-secret", label: "Secret" },
      { id: "L-public", label: "Public" },
      { id: "L-rare", label: "Rare" },
    ]);
  const ids = Array.from({ length: count }, (_, i) => `entry-${i}`);
  corpus.transaction(() => {
    for (let i = 0; i < count; i++)
      insertDocument(corpus, {
        id: ids[i]!,
        sourceId: sourceOf(i),
        version: 3,
        metadata: {
          documentType: "entry",
          extra: {
            labelIds: [i % 5 === 0 ? "L-secret" : "L-public", ...(i === 14 ? ["L-rare"] : [])],
          },
        },
      });
  })();
  // Distinct deterministic directions make recall assertions independent of ties.
  const embeddings = ids.map((_, i) =>
    Float32Array.from({ length: dimensions }, (_, d) => Math.sin((i + 1) * (d + 1) * 0.031)),
  );
  upsertChunks(
    index,
    ids.map((id, i) => ({
      id: `chunk-${id}`,
      documentId: id,
      sourceId: sourceOf(i),
      documentType: "entry",
      chunkIndex: 0,
      content: `Telescope observatory project number ${i}`,
      title: id,
      sourceCreatedAt: "2026-04-03T12:00:00Z",
      embedding: embeddings[i]!,
    })),
  );
  settleFilterValues(corpus);
  refreshFilterListCopy({ corpusDb: corpus, indexDb: index });
  writeFilterCopyBatch(index, buildFilterCopyBatch(corpus, ids));
  for (const { rowid } of index.prepare<[], { rowid: number }>("SELECT rowid FROM chunks").all())
    graph.add(BigInt(rowid), embeddings[rowid - 1]!);
  const reader = {
    search: (query: Float32Array, k: number) => {
      const found = graph.search(query, Math.min(k, count), 1);
      return Array.from(found.keys, (key, i) => ({ key, distance: found.distances[i]! }));
    },
    size: () => graph.size(),
    maybeRefresh: () => {},
    encoding: () => "b1" as const,
  };
  const ranker = LexicalIndex.build(index);
  const query = embeddings[1]!;
  const measure = (body: () => unknown) => {
    const samples: number[] = [];
    for (let i = 0; i < 6; i++) {
      const started = performance.now();
      body();
      if (i) samples.push(performance.now() - started);
    }
    return samples.sort((a, b) => a - b)[2];
  };
  const cases = process.argv.includes("--compare")
    ? [
        { legacy: true, filters: {}, name: "global" },
        { legacy: false, filters: {}, name: "global" },
        {
          legacy: true,
          filters: { sourceIds: [source] },
          name: tinySource ? "13-record-source" : "full-source",
        },
        {
          legacy: false,
          filters: { sourceIds: [source] },
          name: tinySource ? "13-record-source" : "full-source",
        },
      ]
    : [
        {
          legacy,
          filters,
          name: global ? "global" : tinySource ? "13-record-source" : "full-source",
        },
      ];
  if (process.argv.includes("--compare")) {
    for (const old of [true, false])
      cases.push({
        legacy: old,
        filters: { sourceIds: [tinySource ? "ledger:archive" : source] },
        name: "tiny-permitted-large-source",
      });
  }
  for (const { legacy, filters, name } of cases) {
    const policy =
      name === "tiny-permitted-large-source"
        ? shareOnly(tinySource ? "ledger:archive" : source, [label("L-rare")])
        : hide(source, [label("L-secret")]);
    const grant = { capabilityGranted: true, permittedSourceIds: null, filters: [policy] };
    const auth = { filters: [compileSourceFilter(policy, filterFieldsFor(corpus, "ledger"))] };
    const vectorQuery = name === "tiny-permitted-large-source" ? embeddings[14]! : query;
    const preflightMedianMs = measure(() =>
      smallAllowedDocumentIds(
        corpus,
        grant,
        "sourceIds" in filters ? filters.sourceIds : undefined,
        500,
      ),
    );
    const currentRun = <T,>(body: (ids: string[] | undefined) => T) => {
      const ids = smallAllowedDocumentIds(
        corpus,
        grant,
        "sourceIds" in filters ? filters.sourceIds : undefined,
        500,
      );
      return withScopeSearchAuthorization(index, { ...auth, smallDocumentSet: ids !== null }, () =>
        body(ids ?? undefined),
      );
    };
    const legacyRun = <T,>(body: (ids: string[] | undefined) => T) =>
      (baseline?.scope.withScopeSearchAuthorization ?? withScopeSearchAuthorization)(
        index,
        auth,
        () => body(undefined),
      ) as T;
    const run = legacy ? legacyRun : currentRun;
    const bm25Ms = measure(() =>
      run((ids) =>
        (legacy && baseline ? baseline.lexical.bm25Search : bm25Search)(
          index,
          "telescope observatory",
          filters,
          50,
          legacy ? undefined : { ranker, documentIds: ids },
        ),
      ),
    );
    const currentVectors = (ids: string[] | undefined) =>
      boundedExactVectorCandidates(index, vectorQuery, filters, 50, 500, ids) ??
      hnswSearchCandidates(reader, index, vectorQuery, filters, 50, { documentIds: ids });
    const vectorMs = measure(() =>
      run((ids) =>
        legacy
          ? (baseline?.vector.scopedVectorCandidates ?? scopedVectorCandidates)(
              index,
              vectorQuery,
              filters,
              50,
            )
          : currentVectors(ids),
      ),
    );
    const hits = currentRun(currentVectors);
    const exactIds = new Set(
      withScopeSearchAuthorization(index, auth, () =>
        scopedVectorCandidates(index, vectorQuery, filters, 50),
      ).map((hit) => hit.documentId),
    );
    const recallAt50 = hits.filter((hit) => exactIds.has(hit.documentId)).length / exactIds.size;
    const readable = filterReadableDocumentIds(
      corpus,
      grant,
      hits.map((hit) => hit.documentId),
    );
    if (hits.some((hit) => !readable.has(hit.documentId)))
      throw Error("Unauthorized benchmark hit");
    process.stdout.write(
      JSON.stringify({
        engine: legacy
          ? baseline
            ? "baseline-checkout"
            : "exact-fts5-reference"
          : "bounded-exact-ann-memory",
        rows: count,
        scope: name,
        dimensions,
        bm25MedianMs: bm25Ms,
        vectorMedianMs: vectorMs,
        authorizedHits: hits.length,
        preflightMedianMs,
        processPeakResidentBytes: process.resourceUsage().maxRSS * 1024,
        recallAt50,
      }) + "\n",
    );
  }
} finally {
  index.close();
  corpus.close();
  rmSync(dir, { recursive: true, force: true });
}
