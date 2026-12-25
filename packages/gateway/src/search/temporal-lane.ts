// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The temporal lane: the third candidate list fused beside BM25 and vector
 * when a query names a time ("the dentist next month", "invoice from March",
 * "atelier 15 juin").
 *
 * Text lanes rank the whole corpus by words and meaning and treat "next
 * month" as two more words; embedding models in particular barely encode
 * dates. This lane instead starts from the window the query names and ranks
 * only what falls inside it. A document is in the window when either of its
 * times is:
 *
 * - **document time** — when it was sent, written or recorded
 *   (`chunks.source_created_at`), the time "emails from last week" asks
 *   about;
 * - **event time** — a time it is about, read from the gateway's time index
 *   (source-owned projections such as calendar events, date mentions in the
 *   text, the background agent's annotations) and handed in as document ids,
 *   the time "the dentist next month" asks about.
 *
 * Inside the window the query's remaining words rank the chunks: BM25 over
 * FTS5 restricted to the window's rowids, and by meaning — exactly, against
 * the stored embeddings, when the window is a day's worth of chunks, else
 * through the query's deep HNSW neighbourhood kept to the window's chunks. Each list counts a document once,
 * at its best chunk, and the two fuse by reciprocal rank. A query that is
 * nothing but a time ("tomorrow", "Saturday 10 October") has no words left to
 * rank by, so its window is listed event-time documents first, then by
 * document time, newest first.
 *
 * A window can hold a year of a corpus, so membership in it is read from the
 * `source_created_at` and `document_id` indexes alone: its cost grows with the
 * window's index entries, never with its chunk rows. Only the ranked head of
 * each list is joined to `chunks`, where the search's filters, visibility and
 * person restriction apply — and when they reject so much of that head that
 * the list comes up short, a wider head is joined, as the BM25 lane does. A
 * person restriction narrow enough is applied to the window itself instead.
 *
 * Runs inside the candidate-generation core against `index.db` only (it is
 * structured-clone safe and runs on the search worker); the event-time
 * document ids are resolved upstream from `omnesis.db`.
 */

import { activeLexicalRules } from "../indexer/lexical-index-store.js";
import { visibleChunkClause } from "./visible-chunks.js";
import { scopeSearchActive, withScopeSearchPredicate } from "./scope-authorization.js";
import { DEFAULT_VECTOR_CONFIG } from "./search-config.js";
import { boundedExactVectorCandidates } from "./vector-bounded-exact.js";
import { hnswSearchCandidates } from "./vector-hnsw.js";
import { withDocIdRestriction } from "./docid-filter.js";
import { buildMetadataFilter } from "./metadata.js";
import { browseByRecency } from "./browse.js";
import { bm25Search } from "./bm25.js";
import { REJECTED, storedCosine, vectorNorm, type RowReaders } from "./row-job.js";
import {
  cutQuery,
  withReadSnapshot,
  joinRankedCandidates,
  toFts5Query,
  type LexicalRanker,
  type RankedChunk,
} from "./bm25.js";
import type Database from "better-sqlite3";
import type { VectorReadSource } from "../indexer/usearch-index.js";
import type { SearchCandidate, SearchFilters } from "./types.js";

type Db = Database.Database;

/** What the temporal lane needs from the caller; structured-clone safe. */
export interface TemporalLaneRequest {
  /** Document-time windows, half-open, as UTC ISO instants. */
  windows: Array<{ start: string; endExclusive: string }>;
  /** Documents the time index places inside a window (event time), in the index's order. */
  eventDocumentIds: string[];
  /** The query's words with its temporal phrases removed; "" when nothing else is left. */
  text: string;
  /**
   * Embedding of `text`, or null when there is none: no embedder, no words
   * left, or a vector lane that could not rank this generation of the index.
   */
  vector: Float32Array | null;
  /** RRF weight of the lane's list in fusion. */
  weight: number;
}

export interface TemporalLaneReport {
  durationMs: number;
  candidates: number;
  eventDocuments: number;
  bm25Candidates: number;
  vectorCandidates: number;
  /** True when the window was listed by time because nothing else could rank it. */
  timeOrdered: boolean;
}

/**
 * A window of at most this many chunks — about a day of a busy corpus — is
 * ranked by meaning exactly, against its stored embeddings: the global HNSW
 * neighbourhood holds only a handful of a day's chunks. Each is a few KB to
 * read, so wider windows go through HNSW instead.
 */
export const EXACT_WINDOW_MAX_CHUNKS = 1_000;
/**
 * Neighbours read from HNSW for a wider window before keeping those inside
 * it: one native search, deep enough that a window holding a few percent of
 * the corpus still yields a list.
 */
export const WINDOW_NEIGHBOURS = 4_000;
/** A person restriction with at most this many documents bounds the window itself. */
const WINDOW_RESTRICTION_MAX_DOCUMENTS = 5_000;
/** Chunk rows each list ranks per document it needs: documents span several chunks. */
const CHUNKS_PER_DOCUMENT = 4;
/** How far a list's ranked head may widen when filters reject most of it. */
const MAX_HEAD_CHUNKS = 6_400;
/** A type or source filter keeping at most this many chunks is checked against the window first. */
const FILTER_CHECK_MAX_CHUNKS = 20_000;
/** RRF constant joining the lane's BM25 and vector lists. */
const LANE_RRF_K = 60;

/**
 * The temporal lane's candidates: at most `limit` documents inside the
 * query's windows that the search may return, best first, each as its best
 * chunk, ranked from 1.
 */
export function temporalLaneCandidates(
  db: Db,
  usearch: VectorReadSource | undefined,
  lane: TemporalLaneRequest,
  filters: SearchFilters,
  allowedDocumentIds: readonly string[] | undefined,
  limit: number,
  options: {
    commonTokenThreshold: number;
    ranker?: LexicalRanker;
    expectedModelId?: string | null;
    filteredAnnMaxCandidates?: number;
    filteredMinSimilarity?: number;
    /** Shares the window's reads of `chunks` rows with other threads. */
    readers?: RowReaders;
  },
): { candidates: SearchCandidate[]; report: TemporalLaneReport } {
  const start = Date.now();
  const report: TemporalLaneReport = {
    durationMs: 0,
    candidates: 0,
    eventDocuments: lane.eventDocumentIds.length,
    bm25Candidates: 0,
    vectorCandidates: 0,
    timeOrdered: false,
  };
  const finish = (candidates: SearchCandidate[]) => {
    report.candidates = candidates.length;
    report.durationMs = Date.now() - start;
    return { candidates, report };
  };
  if (limit <= 0 || lane.windows.length === 0 || allowedDocumentIds?.length === 0)
    return finish([]);

  if (scopeSearchActive(db)) {
    const window = windowRowids(lane, undefined);
    return withScopeSearchPredicate(
      db,
      { sql: `c.rowid IN (${window.sql})`, params: window.params.map(String) },
      () => {
        const metadata = buildMetadataFilter(filters, "c");
        report.eventDocuments = withDocIdRestriction(
          db,
          "c.document_id",
          allowedDocumentIds,
          ({ clause, params }) =>
            db
              .prepare<unknown[], { n: number }>(
                `SELECT COUNT(DISTINCT c.document_id) AS n FROM chunks c
            WHERE ${visibleChunkClause("c")} AND ${metadata.clause}${clause}
            AND c.document_id IN(SELECT value FROM json_each(?))`,
              )
              .get(...metadata.params, ...params, JSON.stringify(lane.eventDocumentIds))?.n ?? 0,
        );
        const bm25 = bm25Search(db, lane.text, filters, limit, {
          documentIds: allowedDocumentIds,
          commonTokenThreshold: options.commonTokenThreshold,
          ranker: options.ranker,
        }).candidates;
        const rawVector = lane.vector
          ? (boundedExactVectorCandidates(
              db,
              lane.vector,
              filters,
              limit,
              limit * 10,
              allowedDocumentIds,
              options.expectedModelId,
            ) ??
            (usearch
              ? hnswSearchCandidates(usearch, db, lane.vector, filters, limit, {
                  documentIds: allowedDocumentIds,
                  expectedModelId: options.expectedModelId,
                  filteredAnnMaxCandidates: options.filteredAnnMaxCandidates,
                  readers: options.readers,
                })
              : []))
          : [];
        const vector = rawVector.filter(
          (candidate) =>
            candidate.score >=
            (options.filteredMinSimilarity ?? DEFAULT_VECTOR_CONFIG.filteredMinSimilarity),
        );
        report.bm25Candidates = bm25.length;
        report.vectorCandidates = vector.length;
        if (bm25.length || vector.length) return finish(fuseLaneLists(bm25, vector, limit));
        if (lane.text.trim()) return finish([]);
        report.timeOrdered = true;
        const ids = withDocIdRestriction(
          db,
          "c.document_id",
          allowedDocumentIds,
          ({ clause, params }) =>
            db
              .prepare<unknown[], { id: string }>(
                `SELECT c.document_id AS id FROM chunks c WHERE ${visibleChunkClause("c")} AND ${metadata.clause}${clause}
          GROUP BY c.document_id ORDER BY CASE WHEN c.document_id IN (SELECT value FROM json_each(?)) THEN 0 ELSE 1 END,
          MAX(c.source_created_at) DESC LIMIT ?`,
              )
              .all(...metadata.params, ...params, JSON.stringify(lane.eventDocumentIds), limit)
              .map((row) => row.id),
        );
        const order = new Map(ids.map((id, i) => [id, i]));
        return finish(
          browseByRecency(db, filters, ids, limit).sort(
            (a, b) => order.get(a.documentId)! - order.get(b.documentId)!,
          ),
        );
      },
    );
  }
  const allowed = allowedDocumentIds ? new Set(allowedDocumentIds) : undefined;
  const narrow =
    allowedDocumentIds && allowedDocumentIds.length <= WINDOW_RESTRICTION_MAX_DOCUMENTS
      ? allowedDocumentIds
      : undefined;
  const window = windowRowids(lane, narrow);
  if (filtersMissWindow(db, window, filters)) {
    report.timeOrdered = true;
    return finish([]);
  }
  const documents = (rank: (k: number) => RankedChunk[]) =>
    rankedDocuments(db, rank, filters, allowed, limit, options.readers);

  const bm25: SearchCandidate[] = [];
  const vector: SearchCandidate[] = [];
  // The cut and the match must see the same active index.
  const lexical = withReadSnapshot(db, () => {
    const terms = lexicalQuery(db, lane.text, options);
    return terms ? bm25InWindow(db, window, terms, MAX_HEAD_CHUNKS) : null;
  });
  if (lexical) bm25.push(...documents((k) => lexical.slice(0, k)));
  report.bm25Candidates = bm25.length;

  if (lane.vector) {
    const exact =
      countWindowChunks(db, window, EXACT_WINDOW_MAX_CHUNKS + 1) <= EXACT_WINDOW_MAX_CHUNKS;
    const ranked = exact
      ? exactCosineInWindow(db, window, lane.vector, MAX_HEAD_CHUNKS, options.readers)
      : usearch
        ? windowNeighbours(db, usearch, window, lane.vector)
        : null;
    if (ranked) vector.push(...documents((k) => ranked.slice(0, k)));
  }
  report.vectorCandidates = vector.length;

  if (bm25.length === 0 && vector.length === 0) {
    report.timeOrdered = true;
    return finish(
      documents((k) => [...eventFirstChunks(db, lane, k), ...newestInWindows(db, lane, k)]),
    );
  }
  return finish(fuseLaneLists(bm25, vector, limit));
}

/** A `rowid IN (…)` set naming every chunk in the window, read from indexes alone. */
interface WindowRowids {
  sql: string;
  params: Array<string | number>;
}

/**
 * The window's chunks: those created inside a window, and every chunk of an
 * event-time document. With a narrow person restriction, only its documents'
 * chunks are read — through the `document_id` index rather than the date one.
 */
function windowRowids(
  lane: TemporalLaneRequest,
  restriction: readonly string[] | undefined,
): WindowRowids {
  const parts: string[] = [];
  const params: Array<string | number> = [];
  const inRestriction = "document_id IN (SELECT value FROM json_each(?))";
  for (const w of lane.windows) {
    parts.push(
      `SELECT rowid FROM chunks WHERE source_created_at >= ? AND source_created_at < ?${
        restriction ? ` AND ${inRestriction}` : ""
      }`,
    );
    params.push(w.start, w.endExclusive, ...(restriction ? [JSON.stringify(restriction)] : []));
  }
  const allowed = restriction ? new Set(restriction) : undefined;
  const events = lane.eventDocumentIds.filter((id) => !allowed || allowed.has(id));
  if (events.length > 0) {
    parts.push(`SELECT rowid FROM chunks WHERE ${inRestriction}`);
    params.push(JSON.stringify(events));
  }
  return { sql: parts.join(" UNION "), params };
}

/**
 * True when no chunk in the window has a type or source the search accepts, so
 * every list below would rank the window only for the filters to reject all of
 * it. Read from indexes alone; false, for the lists to find out, when the
 * filters keep too many chunks to check cheaply.
 */
function filtersMissWindow(db: Db, window: WindowRowids, filters: SearchFilters): boolean {
  for (const [column, values] of [
    ["document_type", filters.documentTypes],
    ["source_id", filters.sourceIds],
  ] as const) {
    if (!values?.length) continue;
    const kept = db
      .prepare<[string, number], number>(
        `SELECT rowid FROM chunks WHERE ${column} IN (SELECT value FROM json_each(?)) LIMIT ?`,
      )
      .pluck()
      .all(JSON.stringify(values), FILTER_CHECK_MAX_CHUNKS + 1);
    if (kept.length > FILTER_CHECK_MAX_CHUNKS) continue;
    return !db
      .prepare<(string | number)[]>(
        `SELECT 1 FROM json_each(?) WHERE value IN (${window.sql}) LIMIT 1`,
      )
      .get(JSON.stringify(kept), ...window.params);
  }
  return false;
}

/** The window's chunk count, read up to `cap`. */
function countWindowChunks(db: Db, window: WindowRowids, cap: number): number {
  const row = db
    .prepare<(string | number)[], { n: number }>(
      `SELECT COUNT(*) AS n FROM (SELECT 1 FROM (${window.sql}) LIMIT ?)`,
    )
    .get(...window.params, cap);
  return row?.n ?? 0;
}

/** Every window chunk scored by cosine similarity to the query vector, best first, at most `k`. */
function exactCosineInWindow(
  db: Db,
  window: WindowRowids,
  query: Float32Array,
  k: number,
  readers: RowReaders | undefined,
): RankedChunk[] {
  const queryNorm = vectorNorm(query);
  if (queryNorm === 0) return [];
  const scored: RankedChunk[] = [];
  let rowids = db
    .prepare<(string | number)[], number>(window.sql)
    .pluck()
    .all(...window.params);
  if (readers && readers.helpers > 0) {
    const scores = readers.score(db, query, rowids);
    const unknown: number[] = [];
    rowids.forEach((rowid, i) => {
      if (Number.isNaN(scores[i])) unknown.push(rowid);
      else if (scores[i] !== REJECTED) scored.push({ rowid, score: scores[i]! });
    });
    rowids = unknown;
  }
  const rows = db
    .prepare<[string], { rowid: number; embedding: Buffer | null }>(
      "SELECT rowid, embedding FROM chunks WHERE rowid IN (SELECT value FROM json_each(?))",
    )
    .iterate(JSON.stringify(rowids));
  for (const row of rows) {
    // A vector of another dimension belongs to another embedding generation.
    const score = storedCosine(query, queryNorm, row.embedding);
    if (score !== null) scored.push({ rowid: row.rowid, score });
  }
  scored.sort((a, b) => b.score - a.score || a.rowid - b.rowid);
  return scored.slice(0, k);
}

/**
 * A ranked chunk list as documents the search may return: the head of the
 * ranking joined to `chunks` under the search's filters, each document once
 * at its best chunk. When the filters leave fewer than `limit` documents and
 * the ranking had more to give, a wider head is joined.
 */
function rankedDocuments(
  db: Db,
  rank: (k: number) => RankedChunk[],
  filters: SearchFilters,
  allowed: Set<string> | undefined,
  limit: number,
  readers: RowReaders | undefined,
): SearchCandidate[] {
  let previous = -1;
  for (let k = limit * CHUNKS_PER_DOCUMENT; ; k *= 4) {
    const head = Math.min(k, MAX_HEAD_CHUNKS);
    const ranked = rank(head);
    const joined = joinRankedCandidates(db, ranked, filters, ranked.length, readers).filter(
      (c) => !allowed || allowed.has(c.documentId),
    );
    const docs = perDocument(joined, limit);
    // Done when full, when the ranking has nothing more to give, or at the cap.
    const exhausted = ranked.length < head || ranked.length === previous;
    if (docs.length === limit || exhausted || head === MAX_HEAD_CHUNKS) {
      return docs;
    }
    previous = ranked.length;
  }
}

/**
 * The FTS5 query for the lane's words, cut by the active index's lexical
 * version and without its common words, or "" when none is left. Called inside
 * the snapshot the match runs in, so the cut and the index agree.
 */
function lexicalQuery(
  db: Db,
  text: string,
  options: {
    commonTokenThreshold: number;
    ranker?: LexicalRanker;
    expectedModelId?: string | null;
    filteredAnnMaxCandidates?: number;
    filteredMinSimilarity?: number;
  },
): string {
  // Stripping a time phrase can split a quoted phrase ("concert 22 May 2026"
  // leaves an unbalanced quote), so the lane ranks the words, never phrases.
  const words = text.replace(/"/g, " ");
  if (words.trim() === "") return "";
  const rules = activeLexicalRules(db);
  if (!rules) return "";
  // The ranker's statistics count the same terms only when it was built by the active version.
  const stats =
    options.ranker?.rules.version === rules.version ? options.ranker.stats?.(db) : undefined;
  const { query } = cutQuery(db, rules, words, options.commonTokenThreshold, {
    stats: stats ?? undefined,
  });
  return toFts5Query(query);
}

/**
 * BM25 over FTS5, restricted to the window's rowids before any `chunks` row
 * is read. The unary `+` keeps SQLite from handing the rowid set to FTS5 as
 * an index constraint, which would rerun the MATCH once per window rowid.
 */
function bm25InWindow(db: Db, window: WindowRowids, fts: string, k: number): RankedChunk[] {
  try {
    return db
      .prepare<(string | number)[], { rowid: number; s: number }>(
        `SELECT rowid, bm25(chunks_fts, 1.0, 2.0) AS s
           FROM chunks_fts
          WHERE chunks_fts MATCH ? AND +rowid IN (${window.sql})
          ORDER BY s, rowid
          LIMIT ?`,
      )
      .all(fts, ...window.params, k)
      .map((r) => ({ rowid: r.rowid, score: -r.s }));
  } catch (err) {
    if (err instanceof Error && /fts5: syntax error/i.test(err.message)) return [];
    throw err;
  }
}

/**
 * The query's deep HNSW neighbourhood, kept to the window's chunks, best
 * first. Null when the index cannot answer (mid-swap), so the lane ranks by
 * its words alone.
 */
function windowNeighbours(
  db: Db,
  usearch: VectorReadSource,
  window: WindowRowids,
  query: Float32Array,
): RankedChunk[] | null {
  let neighbours: Array<{ key: bigint; distance: number }>;
  try {
    neighbours = usearch.search(query, WINDOW_NEIGHBOURS);
  } catch {
    return null;
  }
  if (neighbours.length === 0) return [];
  const inside = new Set(
    db
      .prepare<(string | number)[], { rowid: number }>(
        `SELECT value AS rowid FROM json_each(?) WHERE value IN (${window.sql})`,
      )
      .all(JSON.stringify(neighbours.map((n) => Number(n.key))), ...window.params)
      .map((r) => r.rowid),
  );
  return neighbours
    .filter((n) => inside.has(Number(n.key)))
    .map((n) => ({ rowid: Number(n.key), score: 1 - n.distance }));
}

/** The first chunk of each event-time document, in the time index's order, at most `k`. */
function eventFirstChunks(db: Db, lane: TemporalLaneRequest, k: number): RankedChunk[] {
  if (lane.eventDocumentIds.length === 0) return [];
  const rows = db
    .prepare<[string], { rowid: number; document_id: string }>(
      `SELECT rowid, document_id FROM chunks
        WHERE document_id IN (SELECT value FROM json_each(?)) AND chunk_index = 0`,
    )
    .all(JSON.stringify(lane.eventDocumentIds.slice(0, k)));
  const order = new Map(lane.eventDocumentIds.map((id, i) => [id, i]));
  return rows
    .sort((a, b) => order.get(a.document_id)! - order.get(b.document_id)!)
    .map((r, i) => ({ rowid: r.rowid, score: -i }));
}

/** The window's newest chunks by document time, newest first, at most `k`. */
function newestInWindows(db: Db, lane: TemporalLaneRequest, k: number): RankedChunk[] {
  const rows = lane.windows.flatMap((w) =>
    db
      .prepare<[string, string, number], { rowid: number; at: string }>(
        `SELECT rowid, source_created_at AS at FROM chunks
          WHERE source_created_at >= ? AND source_created_at < ?
          ORDER BY source_created_at DESC
          LIMIT ?`,
      )
      .all(w.start, w.endExclusive, k),
  );
  return rows
    .sort((a, b) => b.at.localeCompare(a.at) || a.rowid - b.rowid)
    .slice(0, k)
    .map((r, i) => ({ rowid: r.rowid, score: -i }));
}

/** A chunk list as a document list: each document once, at its best chunk, at most `limit`. */
function perDocument(candidates: SearchCandidate[], limit: number): SearchCandidate[] {
  const seen = new Set<string>();
  const docs: SearchCandidate[] = [];
  for (const c of candidates) {
    if (seen.has(c.documentId)) continue;
    seen.add(c.documentId);
    docs.push(c);
    if (docs.length === limit) break;
  }
  return docs;
}

/** BM25 and vector document lists, joined by reciprocal rank into one list. */
function fuseLaneLists(
  bm25: SearchCandidate[],
  vector: SearchCandidate[],
  limit: number,
): SearchCandidate[] {
  const byDoc = new Map<string, { candidate: SearchCandidate; score: number; best: number }>();
  const add = (list: SearchCandidate[]) => {
    list.forEach((candidate, i) => {
      const contribution = 1 / (LANE_RRF_K + i + 1);
      const entry = byDoc.get(candidate.documentId);
      if (!entry) {
        byDoc.set(candidate.documentId, { candidate, score: contribution, best: contribution });
        return;
      }
      entry.score += contribution;
      // The document's chunk is the one the stronger list ranked higher.
      if (contribution > entry.best) {
        entry.candidate = candidate;
        entry.best = contribution;
      }
    });
  };
  add(bm25);
  add(vector);
  return [...byDoc.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry, i) => ({ ...entry.candidate, score: entry.score, rank: i + 1 }));
}
