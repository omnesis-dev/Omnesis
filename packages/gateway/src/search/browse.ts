// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Recency browse — answers restrictor-only queries.
 *
 * A query like `with:Maya`, `from:alice source:gmail`, or
 * `source:whatsapp-messages` carries a document restrictor (a resolved
 * person-filter docId set and/or `source:`/`type:`/`date:` filters) but no
 * free-text terms. BM25 needs FTS MATCH terms and the vector stage needs a
 * query embedding, so neither candidate generator can answer such a query —
 * the pipeline would otherwise fall back to an empty-query KNN that only
 * incidentally returns rows for very large restrictor sets. This lists the
 * matching documents newest-first instead, so "show me everything with X"
 * works uniformly for the CLI, portal, and agent.
 */

import type Database from "better-sqlite3";
type Db = Database.Database;
import { CHUNK_RECENCY_INDEX, CHUNK_STATS_INDEX } from "../indexer/db.js";
import { buildMetadataFilter } from "./metadata.js";
import { withDocIdRestriction, type DocIdRestriction } from "./docid-filter.js";
import { visibleChunkClause } from "./visible-chunks.js";
import type { SearchCandidate, SearchFilters } from "./types.js";

interface BrowseRow {
  rowid: number;
  document_id: string;
  chunk_index: number;
  source_id: string;
  document_type: string | null;
  title: string;
  source_url: string | null;
  source_created_at: string;
  author: string | null;
  tags: string | null;
  relevance_score: number | null;
}

/**
 * The most chunk rows a restrictor may have for the browse to read all of them
 * rather than walk the recency index. Reading this many chunk rows costs about
 * what the walk costs at worst on a corpus of around a million chunks, so
 * neither read is ever far behind the other: a restrictor this small is cheap
 * to read in full, and one larger matches often enough that the walk usually
 * stops within a few thousand index entries.
 */
export const DRIVE_MAX_ROWS = 20_000;

/** How the id query reads `chunks`: from one restrictor's index, or newest-first. */
export type BrowsePlan = { kind: "walk" } | { kind: "drive"; index: DriveIndex };

/** The restrictor indexes a drive reads through: by source, by document, by type. */
type DriveIndex = typeof CHUNK_STATS_INDEX | "idx_chunks_document" | "idx_chunks_type";

export interface LatestRow {
  document_id: string;
  mx: string;
}

/**
 * List documents matching the structured filters, newest first, one
 * representative chunk (the document's first) per document.
 *
 * Documents rank by their newest matching chunk, ties by document id. The ids
 * come from one of two reads, chosen by {@link chooseBrowsePlan}: a small
 * restrictor (a rare source or type, a short document set) is read in full and
 * grouped; anything else walks {@link CHUNK_RECENCY_INDEX} newest-first and
 * stops once it has `limit` documents, so the cost follows the answer rather
 * than the corpus.
 *
 * `documentIds` mirrors `bm25Search`: `undefined` means no person-filter
 * restriction is active; an empty array means a person filter resolved to
 * zero docs, so the result is empty.
 */
export function browseByRecency(
  db: Db,
  filters: SearchFilters,
  documentIds: readonly string[] | undefined,
  limit: number,
): SearchCandidate[] {
  if (documentIds && documentIds.length === 0) return [];

  const idRows = latestDocuments(db, filters, documentIds, limit);
  if (idRows.length === 0) return [];

  const order = new Map<string, number>();
  idRows.forEach((r, i) => order.set(r.document_id, i));
  const ids = idRows.map((r) => r.document_id);

  const chunkRows = db
    .prepare<string[], BrowseRow>(
      `SELECT c.rowid AS rowid, c.document_id AS document_id, c.chunk_index AS chunk_index,
              c.source_id AS source_id, c.document_type AS document_type, c.title AS title,
              c.source_url AS source_url, c.source_created_at AS source_created_at,
              c.author AS author, c.tags AS tags, c.relevance_score AS relevance_score
       FROM chunks c
       WHERE c.document_id IN (${ids.map(() => "?").join(",")})
         AND ${visibleChunkClause("c")}`,
    )
    .all(...ids);

  // Keep the lowest-chunk_index row per document as its representative —
  // chunk 0 carries the document header/title.
  const repByDoc = new Map<string, BrowseRow>();
  for (const row of chunkRows) {
    const existing = repByDoc.get(row.document_id);
    if (!existing || row.chunk_index < existing.chunk_index) {
      repByDoc.set(row.document_id, row);
    }
  }

  // Emit in the recency order from the id query. Score descends with rank
  // so any downstream single-stage projection keeps newest-first.
  const candidates: SearchCandidate[] = [];
  for (const id of ids) {
    const row = repByDoc.get(id);
    if (!row) continue;
    const rank = (order.get(id) ?? 0) + 1;
    candidates.push({
      documentId: row.document_id,
      chunkRowid: row.rowid,
      sourceId: row.source_id,
      documentType: row.document_type ?? "unknown",
      title: row.title,
      sourceUrl: row.source_url,
      sourceCreatedAt: row.source_created_at,
      author: row.author,
      tags: row.tags,
      chunkText: "",
      score: 1 / rank,
      rank,
      relevanceScore: row.relevance_score,
    });
  }
  return candidates;
}

/**
 * The `limit` documents with the newest matching chunk, newest first, ties by
 * document id, each with that chunk's timestamp. `plan` overrides
 * {@link chooseBrowsePlan}, so tests can hold every plan to the same answer.
 */
export function latestDocuments(
  db: Db,
  filters: SearchFilters,
  documentIds: readonly string[] | undefined,
  limit: number,
  plan?: BrowsePlan,
): LatestRow[] {
  if (limit <= 0) return [];
  const { clause: filterClause, params: filterParams } = buildMetadataFilter(filters, "c");

  // The `documentIds` set is unbounded; a large set is staged into a temp table
  // so it never overflows SQLite's bound-variable limit.
  return withDocIdRestriction(db, "c.document_id", documentIds, (docIds) => {
    const where = `${visibleChunkClause("c")}
         AND ${filterClause}${docIds.clause}`;
    const params = [...filterParams, ...docIds.params];
    const read = plan ?? chooseBrowsePlan(db, filters, docIds);
    if (read.kind === "drive") {
      // GROUP BY collapses the per-document chunk fan-out; ORDER BY the newest
      // matching chunk ranks whole documents by recency.
      return db
        .prepare<(string | number)[], LatestRow>(
          `SELECT c.document_id AS document_id, MAX(c.source_created_at) AS mx
             FROM chunks c INDEXED BY ${read.index}
            WHERE ${where}
            GROUP BY c.document_id
            ORDER BY mx DESC, c.document_id ASC
            LIMIT ?`,
        )
        .all(...params, limit);
    }
    return walkNewestFirst(
      db
        .prepare<(string | number)[], LatestRow>(
          `SELECT c.document_id AS document_id, c.source_created_at AS mx
             FROM chunks c INDEXED BY ${CHUNK_RECENCY_INDEX}
            WHERE ${where}
            ORDER BY c.source_created_at DESC`,
        )
        .iterate(...params),
      limit,
    );
  });
}

/**
 * Take chunks newest-first and keep each document's first sighting, which is
 * its newest matching chunk. The walk stops once it holds `limit`
 * documents and has passed every chunk sharing the last one's timestamp, so a
 * tie at the cut is broken by document id exactly as the grouped read does.
 */
export function walkNewestFirst(rows: Iterable<LatestRow>, limit: number): LatestRow[] {
  const latest = new Map<string, string>();
  let cut: string | undefined;
  for (const row of rows) {
    if (cut !== undefined && row.mx !== cut) break;
    if (latest.has(row.document_id)) continue;
    latest.set(row.document_id, row.mx);
    if (latest.size === limit) cut = row.mx;
  }
  return [...latest]
    .map(([document_id, mx]) => ({ document_id, mx }))
    .sort((a, b) => compareBinary(b.mx, a.mx) || compareBinary(a.document_id, b.document_id))
    .slice(0, limit);
}

/** SQLite's BINARY collation: byte order of the UTF-8 encoding. */
function compareBinary(a: string, b: string): number {
  if (a === b) return 0;
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

/**
 * Pick the id query's read. Each restrictor is counted through its own index,
 * no further than {@link DRIVE_MAX_ROWS}; the smallest one within that limit
 * drives, and without one the browse walks the recency index.
 */
export function chooseBrowsePlan(
  db: Db,
  filters: SearchFilters,
  docIds: DocIdRestriction,
): BrowsePlan {
  const sourceIds = filters.sourceIds ?? [];
  const types = filters.documentTypes ?? [];
  const candidates: { index: DriveIndex; rows: number }[] = [];
  if (sourceIds.length > 0) {
    const where = inList("source_id", sourceIds);
    candidates.push({
      index: CHUNK_STATS_INDEX,
      rows: countUpTo(db, CHUNK_STATS_INDEX, where, sourceIds),
    });
  }
  if (docIds.clause !== "") {
    const where = `1=1${docIds.clause}`;
    candidates.push({
      index: "idx_chunks_document",
      rows: countUpTo(db, "idx_chunks_document", where, docIds.params),
    });
  }
  if (types.length > 0) {
    const where = inList("document_type", types);
    candidates.push({
      index: "idx_chunks_type",
      rows: countUpTo(db, "idx_chunks_type", where, types),
    });
  }
  let best: { index: DriveIndex; rows: number } | undefined;
  for (const candidate of candidates) {
    if (candidate.rows <= DRIVE_MAX_ROWS && (!best || candidate.rows < best.rows)) best = candidate;
  }
  return best ? { kind: "drive", index: best.index } : { kind: "walk" };
}

function inList(column: string, values: readonly string[]): string {
  return `c.${column} IN (${values.map(() => "?").join(", ")})`;
}

/** Rows matching `where` through `index`, counted no further than one past {@link DRIVE_MAX_ROWS}. */
function countUpTo(db: Db, index: DriveIndex, where: string, params: readonly string[]): number {
  const row = db
    .prepare<(string | number)[], { n: number }>(
      `SELECT COUNT(*) AS n FROM (SELECT 1 FROM chunks c INDEXED BY ${index} WHERE ${where} LIMIT ?)`,
    )
    .get(...params, DRIVE_MAX_ROWS + 1);
  return row?.n ?? 0;
}

/**
 * Whether a parsed query should be answered by a recency browse: it has no
 * free-text terms but does carry a document restrictor. `allowedDocumentIds`
 * is the resolved person-filter set (`undefined` = no person filter).
 */
export function shouldBrowse(
  effectiveText: string,
  allowedDocumentIds: readonly string[] | undefined,
  filters: SearchFilters,
): boolean {
  if (effectiveText.trim().length > 0) return false;
  const hasPersonFilter = allowedDocumentIds !== undefined;
  const hasMetadataFilter =
    (filters.sourceIds?.length ?? 0) > 0 ||
    (filters.documentTypes?.length ?? 0) > 0 ||
    filters.dateFrom !== undefined ||
    filters.dateTo !== undefined ||
    (filters.tags?.length ?? 0) > 0;
  return hasPersonFilter || hasMetadataFilter;
}
