// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * HNSW vector search via usearch — the sole vector engine for Omnesis.
 * Returns `SearchCandidate[]` so the fusion stage consumes them
 * identically to any other candidate source.
 *
 * usearch has no filtered search in its JS bindings. The strategy is
 * over-fetch by a configurable multiplier, JOIN to `chunks` for
 * metadata, then post-filter in JS. An adaptive retry doubles the
 * over-fetch if the first pass yields too few results after filtering.
 *
 * The graph ranks its candidates by one bit per dimension (see
 * `VECTOR_ENCODING`), which is enough to find the neighbourhood but not to
 * order it. Each candidate's stored vector, read with its metadata, re-ranks
 * the over-fetched set by cosine before it is cut to `limit`. Those reads are
 * most of a search, so with row readers up they are shared: every candidate that
 * passes the filters is scored first, on several threads, and only the best are
 * read with their metadata. The results are the same either way.
 */

import { getActiveIndexVersion, getIndexVersion, LOW_SIGNAL_RELEVANCE } from "../indexer/db.js";
import { scopedVectorCandidates } from "./scoped-vector.js";
import { DEFAULT_VECTOR_CONFIG } from "./search-config.js";
import { scopeSearchActive, scopeSearchSql, scopeSearchCheckpoint } from "./scope-authorization.js";
import { buildMetadataFilter, hasPostJoinFilter, normalizeDateTo } from "./metadata.js";
import { hiddenSourceIdsToExclude } from "./hidden-sources.js";
import { visibleChunkClause } from "./visible-chunks.js";
import { REJECTED, storedCosine, vectorNorm, type RowReaders } from "./row-job.js";
import type Database from "better-sqlite3";
import type { VectorEncoding, VectorReadSource } from "../indexer/usearch-index.js";
import type { SearchCandidate, SearchFilters } from "./types.js";

type Db = Database.Database;

export interface HnswSearchOptions {
  documentIds?: readonly string[];
  filteredAnnMaxCandidates?: number;
  /** Model of the query vector; scoped SQL reads revalidate it inside their short snapshot. */
  expectedModelId?: string | null;
  hnswOverFetch?: number;
  /**
   * When true, apply the over-fetch multiplier to EVERY query, not just
   * filtered ones. usearch returns chunks; the fusion stage dedups to
   * distinct documents, so N chunks collapse to far fewer docs (a long
   * doc yields many near-neighbour chunks). Fetching only `limit` chunks
   * leaves the distinct-doc candidate pool well under `candidateLimit`;
   * over-fetching gives the doc-dedup the headroom to reach `limit`
   * distinct docs. Default false (over-fetch only when filters are
   * present, to feed the JS post-filter).
   */
  alwaysOverFetch?: boolean;
  /**
   * `documentIds` are one kind of document among all others, such as the
   * pictures, so the nearest chunks may hold few of them: rank them all when
   * they are few enough, and otherwise look further for them. Those whose
   * text says too little to have a meaning take no place among them.
   */
  sparseDocuments?: boolean;
  /** Shares the candidates' reads with other threads. */
  readers?: RowReaders;
  /** Filled in as the search runs, for the stage report. */
  cost?: VectorSearchCost;
}

/** Where a vector search's time went. */
export interface VectorSearchCost {
  graphMs: number;
  /** Reading and scoring the candidates' rows. */
  rowsMs: number;
  /** Other threads that shared those reads, at most. */
  rowReaders: number;
}

/** The most sparse documents ranked one by one, which reads every vector they have. */
const MAX_RANKED_DOCUMENTS = 10_000;

export function hnswSearchCandidates(
  usearch: VectorReadSource,
  indexDb: Db,
  queryEmbedding: Float32Array,
  filters: SearchFilters,
  limit: number,
  options: HnswSearchOptions = {},
): SearchCandidate[] {
  const judged: JudgedRows = new Map();
  const rankHead = (k: number) =>
    rankAnnHead(usearch, indexDb, queryEmbedding, k, limit, filters, options, judged);

  if (scopeSearchActive(indexDb)) {
    // SQL checks each bounded ANN head before it can enter ranking. Widen until
    // enough permitted neighbours survive, or the graph is exhausted.
    const size = usearch.size();
    const ceiling = Math.min(
      size,
      Math.max(
        1,
        Math.floor(
          options.filteredAnnMaxCandidates ?? DEFAULT_VECTOR_CONFIG.filteredAnnMaxCandidates,
        ),
      ),
    );
    let k = Math.min(ceiling, Math.max(limit, limit * (options.hnswOverFetch ?? 10)));
    while (k > 0) {
      scopeSearchCheckpoint(indexDb);
      const candidates = rankHead(k);
      if (candidates.length >= limit || k >= size) return candidates;
      if (k >= ceiling)
        return scopedVectorCandidates(
          indexDb,
          queryEmbedding,
          filters,
          limit,
          options.documentIds,
          undefined,
          options.expectedModelId,
        );
      k = Math.min(ceiling, k * 2);
    }
    return [];
  }
  const { documentIds } = options;
  if (options.sparseDocuments && documentIds) {
    if (documentIds.length <= MAX_RANKED_DOCUMENTS)
      return scopedVectorCandidates(
        indexDb,
        queryEmbedding,
        filters,
        limit,
        documentIds,
        undefined,
        options.expectedModelId,
        true,
      );
    const ceiling = Math.min(
      usearch.size(),
      options.filteredAnnMaxCandidates ?? DEFAULT_VECTOR_CONFIG.filteredAnnMaxCandidates,
    );
    for (let k = limit * (options.hnswOverFetch ?? 10); ; k *= 4) {
      const candidates = rankHead(Math.min(k, ceiling));
      if (candidates.length >= limit || k >= ceiling) return candidates;
    }
  }
  const overFetch = options.hnswOverFetch ?? 10;
  const hasDocIdFilter = options.documentIds !== undefined;
  const hasFilters =
    hasPostJoinFilter(filters) ||
    hasDocIdFilter ||
    (filters.sourceIds && filters.sourceIds.length > 0) ||
    (filters.documentTypes && filters.documentTypes.length > 0);

  // Over-fetch headroom. With `alwaysOverFetch`, every query multiplies so
  // the doc-dedup in fusion (N chunks → fewer distinct docs) can still reach
  // `limit` distinct documents. Without it, only filtered queries over-fetch
  // — there the multiplier exists to survive the JS post-filter. `hasFilters`
  // continues to gate the adaptive retry below regardless of this flag.
  const multiplier = options.alwaysOverFetch || hasFilters ? overFetch : 1;
  const effectiveK = Math.max(limit, limit * multiplier);

  const results = rankHead(effectiveK);
  if (results.length >= limit || !hasFilters) return results;

  // Adaptive retry: double the over-fetch for selective filters.
  return rankHead(Math.max(effectiveK * 2, limit * overFetch * 2));
}

/**
 * Rows a search has already judged: the candidate each makes, or null when the
 * search cannot return it. A wider head then reads only its new rows.
 */
type JudgedRows = Map<number, SearchCandidate | null>;

/** Most rows one statement reads in a filtered search, which checks for cancellation between them. */
const SCOPED_BATCH = 256;

/** The graph's `k` nearest chunks that pass the filters, ranked by their stored vectors. */
function rankAnnHead(
  usearch: VectorReadSource,
  indexDb: Db,
  queryEmbedding: Float32Array,
  k: number,
  limit: number,
  filters: SearchFilters,
  { documentIds, expectedModelId, readers, cost, sparseDocuments }: HnswSearchOptions,
  judged: JudgedRows,
): SearchCandidate[] {
  const graphStart = performance.now();
  const hits = usearch.search(queryEmbedding, k);
  if (cost) cost.graphMs += performance.now() - graphStart;
  if (hits.length === 0) return [];

  const encoding = usearch.encoding?.() ?? "f32";
  const distanceByRowid = new Map<number, number>();
  for (const hit of hits) distanceByRowid.set(Number(hit.key), hit.distance);

  const scoped = scopeSearchActive(indexDb);
  const scope = scopeSearchSql(indexDb);
  const readRows = (rowids: readonly number[], withVectors: boolean) => {
    if (scoped && expectedModelId != null) {
      const version = getActiveIndexVersion(indexDb);
      const active = version === null ? null : getIndexVersion(indexDb, version);
      if (
        (version !== null && !active) ||
        (active &&
          (active.embed_model !== expectedModelId || active.embed_dim !== queryEmbedding.length))
      )
        throw new Error("Scoped ANN snapshot belongs to a different embedding generation");
    }
    return indexDb
      .prepare(
        // `content` is deliberately NOT selected: the chunks table is 2+ GB and
        // reading (decrypting, under storage encryption) a content blob for every
        // over-fetched candidate — most of which are discarded by filtering /
        // top-k — is pure waste. The vector stage scores by distance, never by
        // text; the pipeline hydrates `chunkText` for the FINAL results by
        // chunkRowid (see hydrate-chunks.ts), exactly as the BM25 + browse paths do.
        // `embedding`, which re-ranks what the graph's bit codes found, is
        // selected only for rows no reader has scored.
        `SELECT c.rowid, c.document_id, c.source_id, c.document_type,
              c.title, c.source_url, c.source_created_at, c.author, c.tags, c.relevance_score,
              ${withVectors ? "c.embedding" : "NULL AS embedding"}
         ${scoped ? "FROM json_each(?) scope_rows CROSS JOIN chunks c ON c.rowid = scope_rows.value WHERE 1" : `FROM chunks c WHERE c.rowid IN (${rowids.map(() => "?").join(",")})`}
          AND ${visibleChunkClause("c")}
          ${scope.sql === "1" ? "" : `AND (${scope.sql})`}`,
      )
      .all(...(scoped ? [JSON.stringify(rowids)] : rowids), ...scope.params) as Array<{
      rowid: number;
      document_id: string;
      source_id: string;
      document_type: string | null;
      title: string;
      source_url: string | null;
      source_created_at: string;
      author: string | null;
      tags: string | null;
      relevance_score: number | null;
      embedding: Buffer | null;
    }>;
  };
  const docIdSet = documentIds ? new Set(documentIds) : undefined;
  const queryNorm = vectorNorm(queryEmbedding);

  // Tags filter: case-insensitive JSON-array membership check in JS.
  const filterTags = filters.tags?.map((t) => t.toLowerCase());

  // Normalize a bare `dateTo` (YYYY-MM-DD) to end-of-day so the `>` exclusion
  // is inclusive of the whole day — matching the BM25 lexical path. Without
  // this, a doc dated `2026-05-19T14:30:00Z` is wrongly dropped by
  // `dateTo = "2026-05-19"` because `"2026-05-19T…" > "2026-05-19"`.
  const dateTo = filters.dateTo ? normalizeDateTo(filters.dateTo) : undefined;

  // Hidden-from-general-search system sources (see hidden-sources.ts) —
  // the vector path's equivalent of the lexical NOT IN clause.
  const hiddenSourceIds = hiddenSourceIdsToExclude(filters);

  const candidates: SearchCandidate[] = [];
  const fresh: number[] = [];
  for (const rowid of distanceByRowid.keys()) {
    const known = judged.get(rowid);
    if (known === undefined) fresh.push(rowid);
    else if (known) candidates.push(known);
  }

  /** Read rows and keep those that pass the filters, by `scores` or else by their stored vectors. */
  const collectBatch = (rowids: readonly number[], scores?: ReadonlyMap<number, number>): void => {
    for (const rowid of rowids) judged.set(rowid, null);
    const rows = scoped
      ? indexDb.transaction(readRows)(rowids, !scores)
      : readRows(rowids, !scores);
    for (const row of rows) {
      if (hiddenSourceIds.includes(row.source_id)) continue;
      if (filters.sourceIds?.length && !filters.sourceIds.includes(row.source_id)) continue;
      if (
        filters.documentTypes?.length &&
        (!row.document_type || !filters.documentTypes.includes(row.document_type))
      )
        continue;
      if (filters.dateFrom && row.source_created_at < filters.dateFrom) continue;
      if (dateTo && row.source_created_at > dateTo) continue;
      if (docIdSet && !docIdSet.has(row.document_id)) continue;
      if (sparseDocuments && row.relevance_score === LOW_SIGNAL_RELEVANCE) continue;

      if (filterTags?.length) {
        const rowTags: string[] = row.tags ? JSON.parse(row.tags) : [];
        const lower = rowTags.map((t) => t.toLowerCase());
        if (!filterTags.every((ft) => lower.includes(ft))) continue;
      }

      const score =
        scores?.get(row.rowid) ??
        storedCosine(queryEmbedding, queryNorm, row.embedding) ??
        graphScore(distanceByRowid.get(row.rowid), queryEmbedding.length, encoding);
      const candidate: SearchCandidate = {
        documentId: row.document_id,
        chunkRowid: row.rowid,
        sourceId: row.source_id,
        documentType: row.document_type ?? "",
        title: row.title,
        sourceUrl: row.source_url,
        sourceCreatedAt: row.source_created_at,
        author: row.author,
        tags: row.tags,
        chunkText: "", // hydrated for final results by chunkRowid (hydrate-chunks.ts)
        score,
        rank: 0,
        relevanceScore: row.relevance_score,
      };
      judged.set(row.rowid, candidate);
      candidates.push(candidate);
    }
  };
  const collect: CollectRows = (rowids, scores) => {
    const size = scoped ? SCOPED_BATCH : Math.max(1, rowids.length);
    for (let from = 0; from < rowids.length; from += size) {
      scopeSearchCheckpoint(indexDb);
      collectBatch(rowids.slice(from, from + size), scores);
    }
  };

  const rowsStart = performance.now();
  const helpers = readers?.helpers ?? 0;
  if (readers && helpers > 0 && fresh.length > limit) {
    // Tags are left to `collectBatch`: a search needs all of them, the SQL filter any.
    const filter = buildMetadataFilter({ ...filters, tags: undefined }, "c");
    const scores = readers.score(indexDb, queryEmbedding, fresh, filter);
    collectBest(fresh, scores, limit, candidates, judged, collect);
  } else {
    collect(fresh);
  }
  if (cost) {
    cost.rowsMs += performance.now() - rowsStart;
    cost.rowReaders = Math.max(cost.rowReaders, helpers);
  }

  // Equal scores keep rowid order, whichever order the rows were read in.
  candidates.sort((a, b) => b.score - a.score || a.chunkRowid! - b.chunkRowid!);
  return candidates.slice(0, limit).map((candidate, i) => ({ ...candidate, rank: i + 1 }));
}

type CollectRows = (rowids: readonly number[], scores?: ReadonlyMap<number, number>) => void;

/**
 * Collect the best `limit` candidates by scores already known, best first,
 * until `limit` of them passed the filters and no unread row could tie with or
 * beat the last one. A row whose score is unknown could have any, so it is read
 * first, with its vector; batches double, so a filter that rejects nearly every
 * row costs few statements.
 */
function collectBest(
  rowids: readonly number[],
  scores: Float64Array,
  limit: number,
  candidates: SearchCandidate[],
  judged: JudgedRows,
  collect: CollectRows,
): void {
  const known = new Map<number, number>();
  const unknown: number[] = [];
  rowids.forEach((rowid, i) => {
    if (Number.isNaN(scores[i])) unknown.push(rowid);
    else if (scores[i] === REJECTED) judged.set(rowid, null);
    else known.set(rowid, scores[i]);
  });
  collect(unknown);
  const order = [...known].sort(([, a], [, b]) => b - a);
  for (let next = 0; next < order.length;) {
    if (candidates.length >= limit) {
      const last = candidates.map((c) => c.score).sort((a, b) => b - a)[limit - 1];
      if (order[next][1] < last) return;
    }
    const batch = order.slice(next, next === 0 ? limit : next * 2);
    collect(
      batch.map(([rowid]) => rowid),
      known,
    );
    next += batch.length;
  }
}

/** A similarity in [0, 1] from the graph's distance: cosine, or bits that differ. */
function graphScore(
  distance: number | undefined,
  dimensions: number,
  encoding: VectorEncoding,
): number {
  if (distance === undefined) return 0;
  return encoding === "b1" ? 1 - distance / dimensions : 1 - distance;
}
