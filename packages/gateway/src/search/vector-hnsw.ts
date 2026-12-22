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
 * the over-fetched set by cosine before it is cut to `limit`. With row readers,
 * the chunks' compact codes first bound every candidate's cosine, and only the
 * rows that could still place are read; the results are the same either way.
 */

import { getActiveIndexVersion, getIndexVersion } from "../indexer/db.js";
import { scopedVectorCandidates } from "./scoped-vector.js";
import { DEFAULT_VECTOR_CONFIG } from "./search-config.js";
import { scopeSearchActive, scopeSearchSql, scopeSearchCheckpoint } from "./scope-authorization.js";
import { hasPostJoinFilter, normalizeDateTo } from "./metadata.js";
import { hiddenSourceIdsToExclude } from "./hidden-sources.js";
import { visibleChunkClause } from "./visible-chunks.js";
import { UNBOUNDED, type RowReaders } from "./vector-bounds.js";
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
  /** Skips rows whose compact codes rule them out. A source-filtered search does not use it. */
  readers?: RowReaders;
  /** Filled in as the search runs, for the stage report. */
  cost?: VectorSearchCost;
}

/** Where a vector search's time went. */
export interface VectorSearchCost {
  /** Rows of `chunks` read, out of the candidates the graph returned. */
  rowsRead: number;
  graphMs: number;
  boundsMs: number;
  readMs: number;
}

export function hnswSearchCandidates(
  usearch: VectorReadSource,
  indexDb: Db,
  queryEmbedding: Float32Array,
  filters: SearchFilters,
  limit: number,
  options?: HnswSearchOptions,
): SearchCandidate[] {
  if (scopeSearchActive(indexDb)) {
    // SQL checks each bounded ANN head before it can enter ranking. Widen until
    // enough permitted neighbours survive, or the graph is exhausted.
    const size = usearch.size();
    const ceiling = Math.min(
      size,
      Math.max(
        1,
        Math.floor(
          options?.filteredAnnMaxCandidates ?? DEFAULT_VECTOR_CONFIG.filteredAnnMaxCandidates,
        ),
      ),
    );
    let k = Math.min(ceiling, Math.max(limit, limit * (options?.hnswOverFetch ?? 10)));
    while (k > 0) {
      scopeSearchCheckpoint(indexDb);
      const candidates = fetchAndFilter(
        usearch,
        indexDb,
        queryEmbedding,
        k,
        limit,
        filters,
        options?.documentIds,
        options?.expectedModelId,
      );
      if (candidates.length >= limit || k >= size) return candidates;
      if (k >= ceiling)
        return scopedVectorCandidates(
          indexDb,
          queryEmbedding,
          filters,
          limit,
          options?.documentIds,
          undefined,
          options?.expectedModelId,
        );
      k = Math.min(ceiling, k * 2);
    }
    return [];
  }
  const overFetch = options?.hnswOverFetch ?? 10;
  const hasDocIdFilter = options?.documentIds !== undefined;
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
  const multiplier = options?.alwaysOverFetch || hasFilters ? overFetch : 1;
  let effectiveK = Math.max(limit, limit * multiplier);

  const results = fetchAndFilter(
    usearch,
    indexDb,
    queryEmbedding,
    effectiveK,
    limit,
    filters,
    options?.documentIds,
    undefined,
    options,
  );

  if (results.length >= limit || !hasFilters) return results;

  // Adaptive retry: double the over-fetch for selective filters.
  effectiveK = Math.max(effectiveK * 2, limit * overFetch * 2);
  return fetchAndFilter(
    usearch,
    indexDb,
    queryEmbedding,
    effectiveK,
    limit,
    filters,
    options?.documentIds,
    undefined,
    options,
  );
}

function fetchAndFilter(
  usearch: VectorReadSource,
  indexDb: Db,
  queryEmbedding: Float32Array,
  effectiveK: number,
  limit: number,
  filters: SearchFilters,
  documentIds?: readonly string[],
  expectedModelId?: string | null,
  { readers, cost }: Pick<HnswSearchOptions, "readers" | "cost"> = {},
): SearchCandidate[] {
  const graphStart = performance.now();
  const hnswResults = usearch.search(queryEmbedding, effectiveK);
  if (cost) cost.graphMs += performance.now() - graphStart;
  if (hnswResults.length === 0) return [];

  const encoding = usearch.encoding?.() ?? "f32";
  if (!scopeSearchActive(indexDb))
    return rankAnnHead(
      indexDb,
      queryEmbedding,
      hnswResults,
      encoding,
      limit,
      filters,
      documentIds,
      expectedModelId,
      readers,
      cost,
    );
  let head: SearchCandidate[] = [];
  for (let offset = 0; offset < hnswResults.length; offset += 256) {
    scopeSearchCheckpoint(indexDb);
    head.push(
      ...rankAnnHead(
        indexDb,
        queryEmbedding,
        hnswResults.slice(offset, offset + 256),
        encoding,
        limit,
        filters,
        documentIds,
        expectedModelId,
      ),
    );
    head.sort((a, b) => b.score - a.score || a.chunkRowid! - b.chunkRowid!);
    head = head.slice(0, limit);
  }
  head.forEach((row, i) => {
    row.rank = i + 1;
  });
  return head;
}

function rankAnnHead(
  indexDb: Db,
  queryEmbedding: Float32Array,
  hnswResults: Array<{ key: bigint; distance: number }>,
  encoding: VectorEncoding,
  limit: number,
  filters: SearchFilters,
  documentIds?: readonly string[],
  expectedModelId?: string | null,
  readers?: RowReaders,
  cost?: VectorSearchCost,
): SearchCandidate[] {
  const distanceByRowid = new Map<bigint, number>();
  for (const r of hnswResults) distanceByRowid.set(r.key, r.distance);

  // Batch fetch chunk metadata via rowid IN (...).
  const scoped = scopeSearchActive(indexDb);
  const scope = scopeSearchSql(indexDb);
  const read = (rowids: readonly number[]) => {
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
        // `embedding` is selected: the stored vector re-ranks what the graph's
        // bit codes found.
        `SELECT c.rowid, c.document_id, c.source_id, c.document_type,
              c.title, c.source_url, c.source_created_at, c.author, c.tags, c.relevance_score,
              c.embedding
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
  const queryNorm = Math.sqrt(queryEmbedding.reduce((sum, x) => sum + x * x, 0));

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
  /** Read rows and keep those that pass the filters, scored by their stored vectors. */
  const collect = (rowids: readonly number[]): void => {
    const rows = scoped ? indexDb.transaction(read)(rowids) : read(rowids);
    if (cost) cost.rowsRead += rowids.length;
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

      if (filterTags?.length) {
        const rowTags: string[] = row.tags ? JSON.parse(row.tags) : [];
        const lower = rowTags.map((t) => t.toLowerCase());
        if (!filterTags.every((ft) => lower.includes(ft))) continue;
      }

      const score =
        rescore(queryEmbedding, queryNorm, row.embedding) ??
        graphScore(distanceByRowid.get(BigInt(row.rowid)), queryEmbedding.length, encoding);
      candidates.push({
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
      });
    }
  };

  const rowids = hnswResults.map((r) => Number(r.key));
  if (readers && !scoped && rowids.length > limit) {
    collectWithinBounds(indexDb, queryEmbedding, rowids, limit, readers, candidates, collect, cost);
  } else {
    const readStart = performance.now();
    collect(rowids);
    if (cost) cost.readMs += performance.now() - readStart;
  }

  // Equal scores keep rowid order, whichever order the rows were read in.
  candidates.sort((a, b) => b.score - a.score || a.chunkRowid! - b.chunkRowid!);
  for (let i = 0; i < candidates.length; i++) candidates[i].rank = i + 1;
  return candidates.slice(0, limit);
}

/**
 * Collect the candidates that can place among the best `limit`, and leave the
 * rows that cannot unread.
 *
 * The first round reads every row whose best possible score reaches the
 * `limit`-th best score the codes guarantee, which is enough whenever those
 * rows survive the filters. When filters remove some, later rounds read on, at
 * least doubling, until `limit` survivors all beat what any unread row could
 * score, or no row is left. A row without a usable code could score anything,
 * so it is read first.
 */
function collectWithinBounds(
  indexDb: Db,
  queryEmbedding: Float32Array,
  rowids: readonly number[],
  limit: number,
  readers: RowReaders,
  candidates: SearchCandidate[],
  collect: (rowids: readonly number[]) => void,
  cost: VectorSearchCost | undefined,
): void {
  const boundsStart = performance.now();
  const known = readers.bounds(indexDb, queryEmbedding, rowids);
  const order = rowids
    .map((rowid) => ({ rowid, ...(known.get(rowid) ?? UNBOUNDED) }))
    .sort((a, b) => (a.upper === b.upper ? 0 : b.upper - a.upper));
  const readStart = performance.now();
  if (cost) cost.boundsMs += readStart - boundsStart;

  let next = 0;
  while (next < order.length) {
    const unread = order.slice(next);
    let threshold: number;
    let atLeast = Math.max(1, next);
    if (candidates.length >= limit) {
      threshold = nthLargest(
        candidates.map((c) => c.score),
        limit,
      );
      if (unread[0].upper < threshold) break;
      atLeast = 1;
    } else {
      threshold = nthLargest(
        unread.map((c) => c.lower),
        limit - candidates.length,
      );
    }
    const reachable = unread.findIndex((c) => c.upper < threshold);
    const take = Math.max(reachable === -1 ? unread.length : reachable, atLeast);
    const batch = unread.slice(0, take).map((c) => c.rowid);
    readers.warm(indexDb, "vectors", batch);
    collect(batch);
    next += batch.length;
  }
  if (cost) cost.readMs += performance.now() - readStart;
}

/** The `n`-th largest value, or `-Infinity` when there are fewer. */
function nthLargest(values: readonly number[], n: number): number {
  return [...values].sort((a, b) => (a === b ? 0 : b - a))[n - 1] ?? -Infinity;
}

/**
 * Cosine similarity of the query with a candidate's stored vector, or null
 * when the row holds no usable vector of the query's dimension (an orphan the
 * graph still names, a row mid-re-embed, or values that are zero or not
 * finite), in which case the graph's own distance scores it.
 */
function rescore(query: Float32Array, queryNorm: number, stored: Buffer | null): number | null {
  if (!stored || stored.byteLength !== query.length * 4 || queryNorm === 0) return null;
  const vector = new Float32Array(stored.buffer, stored.byteOffset, query.length);
  let dot = 0;
  let norm = 0;
  for (let i = 0; i < query.length; i++) {
    dot += query[i] * vector[i];
    norm += vector[i] * vector[i];
  }
  const score = dot / (queryNorm * Math.sqrt(norm));
  return Number.isFinite(score) ? score : null;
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
