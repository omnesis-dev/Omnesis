// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import usearch from "usearch";
import {
  EMBEDDING_DIM,
  getActiveIndexVersion,
  getIndexVersion,
  LOW_SIGNAL_RELEVANCE,
} from "../indexer/db.js";
import { DEFAULT_SEARCH_PARAMS, DEFAULT_VECTOR_CONFIG } from "./search-config.js";
import { scopeSearchCheckpoint } from "./scope-authorization.js";
import { buildMetadataFilter } from "./metadata.js";
import { withDocIdRestriction } from "./docid-filter.js";
import { visibleChunkClause } from "./visible-chunks.js";
import type { Db } from "../data/types.js";
import type { SearchCandidate, SearchFilters } from "./types.js";

const MAX_BATCH_BYTES =
  DEFAULT_SEARCH_PARAMS.candidateLimit *
  DEFAULT_VECTOR_CONFIG.hnswOverFetch *
  EMBEDDING_DIM *
  Float32Array.BYTES_PER_ELEMENT;

/** Documents whose rows one statement finds, so a long list costs few statements. */
const DOCUMENTS_PER_LOOKUP = 256;

interface Row {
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
  embedding: Buffer;
}

/**
 * Exact SIMD ranking for small permitted sets and the bounded ANN fallback.
 * Read raw headers in pages, then authorize and score only one page at a time.
 * Hidden vectors never enter ranking and cannot consume its candidate budget.
 */
export function scopedVectorCandidates(
  db: Db,
  query: Float32Array,
  filters: SearchFilters,
  limit: number,
  documentIds?: readonly string[],
  boundedRowids?: readonly number[],
  expectedModelId?: string | null,
  /** Leave out documents whose text says too little to have a meaning. */
  skipLowSignal = false,
): SearchCandidate[] {
  if (!query.length || !query.every(Number.isFinite) || limit < 1) return [];
  if (query.byteLength > MAX_BATCH_BYTES)
    throw new Error("Scoped vector exceeds the scoring buffer budget.");
  const expectedVersion = getActiveIndexVersion(db);
  const batchRows = Math.max(1, Math.min(256, Math.floor(MAX_BATCH_BYTES / query.byteLength)));
  const metadata = buildMetadataFilter({ ...filters, tags: undefined });
  const tags = (filters.tags ?? []).map(
    () => "EXISTS (SELECT 1 FROM json_each(c.tags) st WHERE lower(st.value)=?)",
  );
  const headerStatement = db.prepare<[number, number], { rowid: number }>(
    "SELECT rowid FROM chunks WHERE rowid > ? ORDER BY rowid LIMIT ?",
  );
  const documentHeaders = db
    .prepare<[string], number>(
      `SELECT c.rowid FROM json_each(?) ids
         CROSS JOIN chunks c INDEXED BY idx_chunks_document ON c.document_id = ids.value`,
    )
    .pluck();
  return withDocIdRestriction(db, "c.document_id", documentIds, ({ clause, params }) => {
    const statement = db.prepare<
      unknown[],
      Row
    >(`SELECT c.rowid,c.document_id,c.source_id,c.document_type,c.title,
      c.source_url,c.source_created_at,c.author,c.tags,c.relevance_score,c.embedding
      FROM json_each(?) scope_rows CROSS JOIN chunks c ON c.rowid = scope_rows.value
      WHERE c.embedding IS NOT NULL ${skipLowSignal ? `AND c.relevance_score IS NOT ${LOW_SIGNAL_RELEVANCE}` : ""} AND ${visibleChunkClause("c")} AND ${metadata.clause}${clause}
      ${tags.length ? `AND ${tags.join(" AND ")}` : ""}`);
    let head: SearchCandidate[] = [];
    let batch: Row[] = [];
    const flush = () => {
      if (!batch.length) return;
      scopeSearchCheckpoint(db);
      const matrix = new Float32Array(batch.length * query.length);
      for (let i = 0; i < batch.length; i++) {
        if (batch[i]!.embedding.length !== query.byteLength)
          throw new Error("Scoped vector dimensions changed.");
        for (let j = 0; j < query.length; j++) {
          const value = batch[i]!.embedding.readFloatLE(j * 4);
          if (!Number.isFinite(value)) throw new Error("Invalid scoped vector.");
          matrix[i * query.length + j] = value;
        }
      }
      const matches = usearch.exactSearch(
        matrix,
        query,
        query.length,
        batch.length,
        usearch.MetricKind.Cos,
        1,
      );
      for (let i = 0; i < matches.keys.length; i++) {
        const row = batch[Number(matches.keys[i])]!;
        head.push({
          documentId: row.document_id,
          chunkRowid: row.rowid,
          sourceId: row.source_id,
          documentType: row.document_type ?? "",
          title: row.title,
          sourceUrl: row.source_url,
          sourceCreatedAt: row.source_created_at,
          author: row.author,
          tags: row.tags,
          relevanceScore: row.relevance_score,
          chunkText: "",
          score: 1 - matches.distances[i]!,
          rank: 0,
        });
      }
      head.sort((a, b) => b.score - a.score || a.chunkRowid! - b.chunkRowid!);
      head = head.slice(0, limit);
      batch = [];
    };
    function* pages(): Generator<number[]> {
      // A bounded indexed lookup already discovered the complete raw scope.
      // Read only those primary keys; rediscovering them globally would turn a
      // tiny source into a corpus scan despite the bounded scoring predicate.
      if (boundedRowids !== undefined) {
        for (let offset = 0; offset < boundedRowids.length; offset += batchRows) {
          scopeSearchCheckpoint(db);
          yield boundedRowids.slice(offset, offset + batchRows);
        }
        return;
      }
      if (documentIds) {
        const ids = [...new Set(documentIds)];
        for (let from = 0; from < ids.length; from += DOCUMENTS_PER_LOOKUP) {
          scopeSearchCheckpoint(db);
          const rowids = documentHeaders.all(
            JSON.stringify(ids.slice(from, from + DOCUMENTS_PER_LOOKUP)),
          );
          for (let at = 0; at < rowids.length; at += batchRows) {
            scopeSearchCheckpoint(db);
            yield rowids.slice(at, at + batchRows);
          }
        }
        return;
      }
      let after = 0;
      while (true) {
        scopeSearchCheckpoint(db);
        const page = headerStatement.all(after, batchRows).map((row) => row.rowid);
        if (!page.length) break;
        after = page.at(-1)!;
        yield page;
      }
    }
    for (const page of pages()) {
      batch = db.transaction(() => {
        const version = getActiveIndexVersion(db);
        const active = version === null ? null : getIndexVersion(db, version);
        if (
          version !== expectedVersion ||
          (version !== null && !active) ||
          (active &&
            (active.embed_dim !== query.length ||
              (expectedModelId != null && active.embed_model !== expectedModelId)))
        )
          throw new Error("Exact vector snapshot belongs to a different embedding generation");
        return statement.all(
          JSON.stringify(page),
          ...metadata.params,
          ...params,
          ...(filters.tags ?? []).map((tag) => tag.toLowerCase()),
        );
      })();
      flush();
    }
    head.forEach((row, i) => {
      row.rank = i + 1;
    });
    return head;
  });
}
